import type { Pool } from "pg";
import { meetingCipher, openGeneratedNotes, sealGeneratedNotes, type ContentCipher } from "./content";
import { withTransaction, type Db } from "./db";
import { normalizeEmail } from "./identity";
import { listSpeakers, type MeetingSource } from "./meetings";
import type { MeetNaming } from "./notes/caption-names";
import { isSelfCaption } from "./notes/caption-names";
import { renameInNotes, type GeneratedNotes } from "./notes/schema";
import {
  matchDirectoryUser,
  outranks,
  plainPersonName,
  resolveSpeakerIdentity,
  type DirectoryUser,
  type KnownPerson,
  type SpeakerClaim,
  type SpeakerIdentity,
  type SpeakerOrigin,
  type UserMatch,
} from "./notes/speaker-identity";
import { isAnonymousSpeaker, type SpeakerCandidate } from "./notes/speakers";
import { learnAlias } from "./user-aliases";
import { APP_SYSTEM_SPEAKER_LABEL, isMixedSpeakerLabel, TAB_SPEAKER_LABEL } from "./route-helpers";
import { voiceHints, type VoiceHint } from "./voice-details";

export type MeetingSpeaker = {
  speaker: string;
  anonymous: boolean;
  userId: string | null;
  avatarUrl: string | null;
  email: string | null;
  origin: SpeakerOrigin | null;
  confirmed: boolean;
  voice: VoiceHint | null;
};

export type PersonResult = { userId: string; name: string; email: string; avatarUrl: string | null };

export type SpeakerSources = { meet?: MeetNaming; ai?: Map<string, string>; aiPeople?: Map<string, string>; attendees?: KnownPerson[] };

export type SpeakerAssignment = { from: string; name: string; userId: string | null; email: string | null };

export type SpeakerMerge = { from: string; into: string };

export type SpeakerMergeResult = { renamed: number; notesChanged: boolean; kept: string };

type StoredRow = {
  speaker: string;
  origin: SpeakerOrigin;
  user_id: string | null;
  confirmed_at: Date | null;
  original_label: string | null;
  meet_participant_id: string | null;
};

const ORIGIN_ORDER: SpeakerOrigin[] = ["manual", "recorder", "meet", "calendar", "ai"];
const PEOPLE_RESULTS = 8;
const PEOPLE_MIN_CHARS = 2;
const LIKELY_PEOPLE_LIMIT = 60;
const RECENT_MEETING_DAYS = 90;
const MEET_LINE_SOURCES = ["caption", "chat"];
const ACCENTED = "áàâãäéèêëíìîïóòôõöúùûüçñ";
const PLAIN = "aaaaaeeeeiiiiooooouuuucn";

async function directoryUsers(db: Db): Promise<DirectoryUser[]> {
  const result = await db.query<DirectoryUser>(
    `SELECT u.id, u.name, u.email, COALESCE(array_agg(a.plain_alias) FILTER (WHERE a.plain_alias IS NOT NULL), '{}') AS aliases
     FROM users u LEFT JOIN user_aliases a ON a.user_id = u.id
     GROUP BY u.id`,
  );
  return result.rows;
}

async function directoryPeople(db: Db): Promise<KnownPerson[]> {
  const result = await db.query<KnownPerson>("SELECT name, email FROM directory_people WHERE name <> ''");
  return result.rows;
}

async function storedRows(db: Db, meetingId: string, cipher: ContentCipher): Promise<Map<string, StoredRow>> {
  const result = await db.query<StoredRow>(
    "SELECT speaker, origin, user_id, confirmed_at, original_label, meet_participant_id FROM meeting_speakers WHERE meeting_id = $1",
    [meetingId],
  );
  return new Map(
    result.rows.map((row) => {
      const speaker = cipher.open(row.speaker);
      return [speaker, { ...row, speaker, original_label: row.original_label === null ? null : cipher.open(row.original_label) }];
    }),
  );
}

async function writeIdentity(db: Db, meetingId: string, identity: SpeakerIdentity, confirmedBy: string | null, cipher: ContentCipher): Promise<void> {
  await db.query(
    `INSERT INTO meeting_speakers (meeting_id, speaker, original_label, user_id, email, origin, user_match, meet_participant_id, confirmed_by, confirmed_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, CASE WHEN $9::uuid IS NULL THEN NULL ELSE now() END)
     ON CONFLICT (meeting_id, speaker) DO UPDATE SET
       original_label = COALESCE(EXCLUDED.original_label, meeting_speakers.original_label),
       user_id = EXCLUDED.user_id,
       email = EXCLUDED.email,
       origin = EXCLUDED.origin,
       user_match = EXCLUDED.user_match,
       meet_participant_id = COALESCE(EXCLUDED.meet_participant_id, meeting_speakers.meet_participant_id),
       confirmed_by = EXCLUDED.confirmed_by,
       confirmed_at = EXCLUDED.confirmed_at,
       updated_at = now()`,
    [
      meetingId,
      cipher.label(identity.speaker),
      identity.originalLabel === null ? null : cipher.label(identity.originalLabel),
      identity.userId,
      identity.email,
      identity.origin,
      identity.userMatch,
      identity.meetParticipantId,
      confirmedBy,
    ],
  );
}

function isMeetPersonName(name: string): boolean {
  return !isSelfCaption(name) && !isAnonymousSpeaker(name);
}

async function meetLineSpeakers(db: Db, meetingId: string, cipher: ContentCipher): Promise<string[]> {
  const result = await db.query<{ speaker: string }>(
    "SELECT DISTINCT speaker FROM transcript_lines WHERE meeting_id = $1 AND source = ANY($2::text[]) AND speaker <> ''",
    [meetingId, MEET_LINE_SOURCES],
  );
  return result.rows.map((row) => cipher.open(row.speaker)).filter(isMeetPersonName);
}

function strongestClaims(claims: SpeakerClaim[]): SpeakerClaim[] {
  const best = new Map<string, SpeakerClaim>();
  for (const claim of claims) {
    const current = best.get(claim.speaker);
    if (!current || ORIGIN_ORDER.indexOf(claim.origin) < ORIGIN_ORDER.indexOf(current.origin)) best.set(claim.speaker, claim);
  }
  return [...best.values()];
}

export async function recordSpeakerSources(pool: Pool, meetingId: string, sources: SpeakerSources): Promise<number> {
  const meeting = await pool.query<{ source: MeetingSource; owner_name: string; owner_email: string }>(
    "SELECT m.source, u.name AS owner_name, u.email AS owner_email FROM meetings m JOIN users u ON u.id = m.owner_id WHERE m.id = $1",
    [meetingId],
  );
  const row = meeting.rows[0];
  if (!row) return 0;
  const spoken = new Set(await listSpeakers(pool, meetingId));
  const cipher = await meetingCipher(pool, meetingId);
  const mixedLabel = row.source === "app" ? APP_SYSTEM_SPEAKER_LABEL : TAB_SPEAKER_LABEL;
  const participants = sources.meet?.participants ?? new Map<string, string>();
  const claims: SpeakerClaim[] = [{ speaker: row.owner_name, origin: "recorder", email: row.owner_email }];
  for (const [label, name] of sources.meet?.byLabel ?? []) claims.push({ speaker: name, origin: "meet", originalLabel: label, meetParticipantId: participants.get(name) ?? null });
  for (const name of sources.meet?.byKey.values() ?? []) claims.push({ speaker: name, origin: "meet", originalLabel: mixedLabel, meetParticipantId: participants.get(name) ?? null });
  for (const speaker of await meetLineSpeakers(pool, meetingId, cipher)) claims.push({ speaker, origin: "meet", meetParticipantId: participants.get(speaker) ?? null });
  const inMeet = new Set([...participants.keys()].filter(isMeetPersonName));
  for (const name of inMeet) claims.push({ speaker: name, origin: "meet", meetParticipantId: participants.get(name) ?? null });
  const attendees = sources.attendees ?? [];
  for (const attendee of attendees) claims.push({ speaker: attendee.name, origin: "calendar", email: attendee.email });
  for (const [label, name] of sources.ai ?? []) claims.push({ speaker: name, origin: "ai", originalLabel: label, userId: sources.aiPeople?.get(name) ?? null });
  const wanted = strongestClaims(claims.filter((claim) => spoken.has(claim.speaker) || (claim.origin === "meet" && inMeet.has(claim.speaker))));
  if (wanted.length === 0) return 0;
  return withTransaction(pool, async (db) => {
    await db.query("SELECT id FROM meetings WHERE id = $1 FOR UPDATE", [meetingId]);
    const users = await directoryUsers(db);
    const directory = await directoryPeople(db);
    const stored = await storedRows(db, meetingId, cipher);
    let written = 0;
    for (const claim of wanted) {
      const current = stored.get(claim.speaker);
      if (!outranks(claim.origin, current ? { origin: current.origin, confirmedAt: current.confirmed_at } : null)) continue;
      await writeIdentity(db, meetingId, resolveSpeakerIdentity(claim, users, attendees, directory), null, cipher);
      written += 1;
    }
    return written;
  });
}

const FILL_ONLY_UNKNOWN = `ON CONFLICT (meeting_id, speaker) DO UPDATE SET
       user_id = EXCLUDED.user_id,
       email = EXCLUDED.email,
       user_match = EXCLUDED.user_match,
       origin = EXCLUDED.origin,
       updated_at = now()
     WHERE meeting_speakers.user_id IS NULL AND meeting_speakers.email IS NULL AND meeting_speakers.confirmed_at IS NULL`;

type CapturedSpeakerRow = {
  speaker: string;
  original_label: string | null;
  user_id: string | null;
  email: string | null;
  origin: SpeakerOrigin;
  user_match: UserMatch | null;
  meet_participant_id: string | null;
};

async function copyCapturedSpeakers(db: Db, meetingId: string, cipher: ContentCipher): Promise<number> {
  const capture = await db.query<{ capture_of: string | null }>("SELECT capture_of FROM meetings WHERE id = $1", [meetingId]);
  const fromId = capture.rows[0]?.capture_of;
  if (!fromId) return 0;
  const known = await db.query<CapturedSpeakerRow>(
    `SELECT speaker, original_label, user_id, email, origin, user_match, meet_participant_id FROM meeting_speakers
     WHERE meeting_id = $1 AND (user_id IS NOT NULL OR email IS NOT NULL)`,
    [fromId],
  );
  if (known.rows.length === 0) return 0;
  const from = await meetingCipher(db, fromId);
  const spoken = new Set(await listSpeakers(db, meetingId));
  let copied = 0;
  for (const row of known.rows) {
    const speaker = from.open(row.speaker);
    if (!spoken.has(speaker)) continue;
    const saved = await db.query(
      `INSERT INTO meeting_speakers (meeting_id, speaker, original_label, user_id, email, origin, user_match, meet_participant_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
       ${FILL_ONLY_UNKNOWN}`,
      [
        meetingId,
        cipher.label(speaker),
        row.original_label === null ? null : cipher.label(from.open(row.original_label)),
        row.user_id,
        row.email,
        row.origin,
        row.user_match,
        row.meet_participant_id,
      ],
    );
    copied += saved.rowCount ?? 0;
  }
  return copied;
}

type UnknownSpeakerRow = { speaker: string; from_meet: boolean; owner_name: string; stored: boolean };

function needsIdentity(row: UnknownSpeakerRow): boolean {
  if (!isMeetPersonName(row.speaker) || isMixedSpeakerLabel(row.speaker)) return false;
  return row.from_meet || plainPersonName(row.speaker) !== plainPersonName(row.owner_name);
}

export async function fillMissingSpeakers(db: Db, meetingId: string, attendees: KnownPerson[] = []): Promise<number> {
  const cipher = await meetingCipher(db, meetingId);
  const copied = await copyCapturedSpeakers(db, meetingId, cipher);
  const unknown = await db.query<UnknownSpeakerRow>(
    `SELECT tl.speaker, bool_or(tl.source = ANY($2::text[])) AS from_meet, min(u.name) AS owner_name, bool_or(ms.speaker IS NOT NULL) AS stored
     FROM transcript_lines tl
     JOIN meetings m ON m.id = tl.meeting_id
     JOIN users u ON u.id = m.owner_id
     LEFT JOIN meeting_speakers ms ON ms.meeting_id = tl.meeting_id AND ms.speaker = tl.speaker
     WHERE tl.meeting_id = $1 AND tl.speaker <> ''
       AND (ms.speaker IS NULL OR (ms.user_id IS NULL AND ms.email IS NULL AND ms.confirmed_at IS NULL))
     GROUP BY tl.speaker`,
    [meetingId, MEET_LINE_SOURCES],
  );
  const named = unknown.rows.map((row) => ({ ...row, speaker: cipher.open(row.speaker) })).filter(needsIdentity);
  if (named.length === 0) return copied;
  const users = await directoryUsers(db);
  const directory = await directoryPeople(db);
  let written = copied;
  for (const row of named) {
    const identity = resolveSpeakerIdentity({ speaker: row.speaker, origin: row.from_meet ? "meet" : "ai" }, users, attendees, directory);
    if (row.stored && !identity.userId && !identity.email) continue;
    const saved = await db.query(
      `INSERT INTO meeting_speakers (meeting_id, speaker, user_id, email, origin, user_match)
       VALUES ($1, $2, $3, $4, $5, $6)
       ${FILL_ONLY_UNKNOWN}`,
      [meetingId, cipher.label(identity.speaker), identity.userId, identity.email, identity.origin, identity.userMatch],
    );
    written += saved.rowCount ?? 0;
  }
  return written;
}

export async function listMeetingSpeakers(db: Db, meetingId: string, options: { withEmail: boolean }): Promise<MeetingSpeaker[]> {
  const speakers = await listSpeakers(db, meetingId);
  if (speakers.length === 0) return [];
  const cipher = await meetingCipher(db, meetingId);
  const result = await db.query<{ speaker: string; user_id: string | null; avatar_url: string | null; email: string | null; origin: SpeakerOrigin; confirmed_at: Date | null }>(
    `SELECT ms.speaker, ms.user_id, u.avatar_url, ms.email, ms.origin, ms.confirmed_at FROM meeting_speakers ms
     LEFT JOIN users u ON u.id = ms.user_id
     WHERE ms.meeting_id = $1 AND ms.speaker = ANY($2::text[])`,
    [meetingId, speakers.map((speaker) => cipher.label(speaker))],
  );
  const bySpeaker = new Map(result.rows.map((row) => [cipher.open(row.speaker), row]));
  const hints = await voiceHints(db, meetingId, speakers);
  return speakers.map((speaker) => {
    const row = bySpeaker.get(speaker);
    return {
      speaker,
      anonymous: isAnonymousSpeaker(speaker) || isMixedSpeakerLabel(speaker),
      userId: row?.user_id ?? null,
      avatarUrl: row?.avatar_url ?? null,
      email: options.withEmail ? (row?.email ?? null) : null,
      origin: row?.origin ?? null,
      confirmed: Boolean(row?.confirmed_at),
      voice: hints.get(speaker) ?? null,
    };
  });
}

function isSpokenName(speaker: string): boolean {
  return !isAnonymousSpeaker(speaker) && !isMixedSpeakerLabel(speaker);
}

async function learnSpokenNames(
  db: Db,
  chosen: DirectoryUser,
  users: DirectoryUser[],
  assignment: SpeakerAssignment,
  previous: StoredRow | undefined,
  actorId: string,
): Promise<void> {
  if (previous?.user_id && previous.user_id !== chosen.id) return;
  for (const spoken of new Set([assignment.from, assignment.name])) {
    if (!isSpokenName(spoken)) continue;
    if (users.some((user) => user.id !== chosen.id && plainPersonName(user.name) === plainPersonName(spoken))) continue;
    await learnAlias(db, chosen, spoken, actorId);
  }
}

export async function likelyPeople(db: Db, meetingId: string): Promise<SpeakerCandidate[]> {
  const result = await db.query<{ id: string; name: string; aliases: string[] }>(
    `WITH meeting AS (SELECT owner_id, folder_id FROM meetings WHERE id = $1),
     ranked AS (
       SELECT owner_id AS user_id, 0 AS rank FROM meeting
       UNION ALL
       SELECT fm.user_id, 1 FROM folder_members fm JOIN folders f ON f.id = fm.folder_id AND f.deleted_at IS NULL
       WHERE fm.removed_at IS NULL AND fm.folder_id = (SELECT folder_id FROM meeting)
       UNION ALL
       SELECT ms.user_id, 2 FROM meeting_speakers ms JOIN meetings m ON m.id = ms.meeting_id
       WHERE ms.user_id IS NOT NULL AND m.id <> $1 AND m.deleted_at IS NULL
         AND m.owner_id = (SELECT owner_id FROM meeting) AND m.started_at > now() - make_interval(days => $2)
       UNION ALL
       SELECT fm.user_id, 3 FROM folder_members fm
       JOIN folders f ON f.id = fm.folder_id AND f.deleted_at IS NULL
       JOIN folder_members mine ON mine.folder_id = fm.folder_id AND mine.user_id = (SELECT owner_id FROM meeting) AND mine.removed_at IS NULL
       WHERE fm.removed_at IS NULL
     ),
     best AS (SELECT user_id, min(rank) AS rank FROM ranked GROUP BY user_id)
     SELECT u.id, u.name, COALESCE(array_agg(a.alias ORDER BY lower(a.alias)) FILTER (WHERE a.alias IS NOT NULL), '{}') AS aliases
     FROM best JOIN users u ON u.id = best.user_id
     LEFT JOIN user_aliases a ON a.user_id = u.id
     GROUP BY u.id, u.name, best.rank
     ORDER BY best.rank, u.name
     LIMIT $3`,
    [meetingId, RECENT_MEETING_DAYS, LIKELY_PEOPLE_LIMIT],
  );
  return result.rows.map((row) => ({ userId: row.id, name: row.name, aliases: row.aliases }));
}

async function moveSpeaker(db: Db, meetingId: string, from: string, to: string, cipher: ContentCipher): Promise<{ renamed: number; notesChanged: boolean }> {
  const lines = await db.query("UPDATE transcript_lines SET speaker = $3, updated_at = now() WHERE meeting_id = $1 AND speaker = $2", [meetingId, cipher.label(from), cipher.label(to)]);
  await db.query("DELETE FROM meeting_speakers WHERE meeting_id = $1 AND speaker = $2", [meetingId, cipher.label(from)]);
  const note = await db.query<{ generated: unknown }>("SELECT generated FROM notes WHERE meeting_id = $1 FOR UPDATE", [meetingId]);
  const generated: GeneratedNotes | null = openGeneratedNotes(cipher, note.rows[0]?.generated);
  if (!generated) return { renamed: lines.rowCount ?? 0, notesChanged: false };
  const swapped = renameInNotes(generated, from, to);
  const notesChanged = JSON.stringify(swapped) !== JSON.stringify(generated);
  if (notesChanged) await db.query("UPDATE notes SET generated = $2::jsonb, updated_at = now() WHERE meeting_id = $1", [meetingId, sealGeneratedNotes(cipher, swapped)]);
  return { renamed: lines.rowCount ?? 0, notesChanged };
}

export async function assignSpeaker(
  pool: Pool,
  meetingId: string,
  actorId: string,
  assignment: SpeakerAssignment,
): Promise<{ renamed: number; notesChanged: boolean }> {
  return withTransaction(pool, async (db) => {
    await db.query("SELECT id FROM meetings WHERE id = $1 FOR UPDATE", [meetingId]);
    const cipher = await meetingCipher(db, meetingId);
    const stored = await storedRows(db, meetingId, cipher);
    const previous = stored.get(assignment.from);
    const moved = assignment.from === assignment.name ? { renamed: 0, notesChanged: false } : await moveSpeaker(db, meetingId, assignment.from, assignment.name, cipher);
    const users = await directoryUsers(db);
    const chosen = assignment.userId ? users.find((user) => user.id === assignment.userId) ?? null : null;
    const email = chosen ? chosen.email.toLowerCase() : normalizeEmail(assignment.email);
    const found = chosen ? { user: chosen, match: "email" as UserMatch } : email ? matchDirectoryUser({ name: assignment.name, email }, users) : null;
    if (chosen) await learnSpokenNames(db, chosen, users, assignment, previous, actorId);
    const originalLabel = previous?.original_label ?? (isAnonymousSpeaker(assignment.from) ? assignment.from : null);
    await writeIdentity(
      db,
      meetingId,
      {
        speaker: assignment.name,
        originalLabel,
        userId: found?.user.id ?? null,
        email,
        origin: "manual",
        userMatch: found?.match ?? null,
        meetParticipantId: previous?.meet_participant_id ?? null,
      },
      actorId,
      cipher,
    );
    return moved;
  });
}

export function keptSpeaker(merge: SpeakerMerge): { removed: string; kept: string } {
  if (!isSpokenName(merge.into) && isSpokenName(merge.from)) return { removed: merge.into, kept: merge.from };
  return { removed: merge.from, kept: merge.into };
}

export async function mergeSpeakers(pool: Pool, meetingId: string, merge: SpeakerMerge): Promise<SpeakerMergeResult | null> {
  const { removed, kept } = keptSpeaker(merge);
  return withTransaction(pool, async (db) => {
    await db.query("SELECT id FROM meetings WHERE id = $1 FOR UPDATE", [meetingId]);
    const spoken = await listSpeakers(db, meetingId);
    if (!spoken.includes(merge.from) || !spoken.includes(merge.into)) return null;
    return { ...(await moveSpeaker(db, meetingId, removed, kept, await meetingCipher(db, meetingId))), kept };
  });
}

function escapeLike(text: string): string {
  return text.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export const DIRECTORY_PERSON_PREFIX = "directory:";

export function directoryPersonEmail(userId: unknown): string | null {
  if (typeof userId !== "string" || !userId.startsWith(DIRECTORY_PERSON_PREFIX)) return null;
  return normalizeEmail(userId.slice(DIRECTORY_PERSON_PREFIX.length));
}

export async function findDirectoryName(db: Db, email: string): Promise<string> {
  const result = await db.query<{ name: string }>("SELECT name FROM directory_people WHERE email = $1", [email]);
  return result.rows[0]?.name ?? "";
}

export async function searchPeople(db: Db, query: string, domains: string[] = []): Promise<PersonResult[]> {
  const term = query.replace(/\s+/g, " ").trim().toLowerCase();
  if (term.length < PEOPLE_MIN_CHARS) return [];
  const pattern = `%${escapeLike(term.normalize("NFD").replace(/[\u0300-\u036f]/g, ""))}%`;
  const result = await db.query<{ id: string; name: string; email: string; avatar_url: string | null }>(
    `SELECT u.id, u.name, u.email, COALESCE(u.avatar_url, dp.photo_url) AS avatar_url FROM users u
     LEFT JOIN directory_people dp ON dp.email = lower(u.email)
     WHERE translate(lower(u.name), $2, $3) LIKE $1 OR lower(u.email) LIKE $1
     ORDER BY u.last_seen_at DESC NULLS LAST, u.name
     LIMIT $4`,
    [pattern, ACCENTED, PLAIN, PEOPLE_RESULTS],
  );
  const people: PersonResult[] = result.rows.map((row) => ({ userId: row.id, name: row.name, email: row.email, avatarUrl: row.avatar_url }));
  if (people.length >= PEOPLE_RESULTS || domains.length === 0) return people;
  const known = people.map((person) => person.email.toLowerCase());
  const directory = await db.query<{ email: string; name: string; photo_url: string | null }>(
    `SELECT dp.email, dp.name, dp.photo_url FROM directory_people dp
     WHERE (translate(lower(dp.name), $2, $3) LIKE $1 OR dp.email LIKE $1)
       AND split_part(dp.email, '@', 2) = ANY($4::text[])
       AND NOT (dp.email = ANY($5::text[]))
       AND NOT EXISTS (SELECT 1 FROM users u WHERE lower(u.email) = dp.email)
     ORDER BY dp.name, dp.email
     LIMIT $6`,
    [pattern, ACCENTED, PLAIN, domains, known, PEOPLE_RESULTS - people.length],
  );
  for (const row of directory.rows) {
    people.push({ userId: `${DIRECTORY_PERSON_PREFIX}${row.email}`, name: row.name, email: row.email, avatarUrl: row.photo_url });
  }
  return people;
}
