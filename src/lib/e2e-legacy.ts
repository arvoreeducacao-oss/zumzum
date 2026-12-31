import type { Pool } from "pg";
import { withTransaction, type Db } from "./db";
import { badRequest, forbidden, HttpError, notFound } from "./errors";
import { isSealedText, MINUTES_PER_DAY, sealMeetingIn, type MeetingSealUpdate, type SealedField } from "./e2e-meetings";
import { normalizeEmail } from "./identity";
import { noteParticipants } from "./meeting-participants";
import { listSpeakers, listTranscriptLines, loadMeetingWithoutAccessCheck, loadNote, type TranscriptLine } from "./meetings";
import { stripPrintRefs, type GeneratedNotes } from "./notes/schema";

export const LEGACY_PAGE_SIZE = 100;
export const CONVERT_BODY_BYTES = 16 * 1024 * 1024;
export const MAX_CONVERT_WRAPS = 600;

const MINUTE_MS = 60_000;
const CONVERTIBLE_STATES = ["ready", "summary-failed"];
const OWNER_KINDS = ["owner", "summary", "transcript"] as const;

export type LegacyLine = { speaker: number; text: string; startMs: number; endMs: number };
export type LegacyBlock = { minute: number; text: string };
export type LegacyRecipient = { email: string; keyVersion: number; kinds: ("summary" | "transcript")[] };
export type LegacyMeeting = {
  id: string;
  revision: string;
  visibility: string;
  shareTranscript: boolean;
  fields: Partial<Record<SealedField, string>>;
  blocks: LegacyBlock[];
  audience: LegacyRecipient[];
  sharedWith: string[];
};
export type LegacyPage = { ids: string[]; total: number; next: string | null };
export type LegacyScope = "all" | "private";
export type SealedBlock = { minute: number; sealed: string };
export type ConversionInput = MeetingSealUpdate & { revision: string; blocks: SealedBlock[] };

const TOO_LONG_SQL = `EXISTS (SELECT 1 FROM transcript_lines t WHERE t.meeting_id = m.id AND t.at >= m.started_at + interval '1 day')`;

const UNSHARED_SQL = `(m.visibility = 'private' AND m.folder_id IS NULL AND NOT EXISTS (SELECT 1 FROM meeting_shares s WHERE s.meeting_id = m.id))`;

const PENDING_SQL = `m.owner_id = $1 AND m.deleted_at IS NULL AND m.state = ANY($2::text[])
  AND NOT EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id)
  AND NOT ${TOO_LONG_SQL}`;

function pendingSql(scope: LegacyScope): string {
  return scope === "private" ? `${PENDING_SQL} AND ${UNSHARED_SQL}` : PENDING_SQL;
}

const REVISION_SQL = `SELECT md5(concat_ws('|',
    m.updated_at, m.title, m.state, m.visibility, m.folder_id, m.share_transcript,
    (SELECT concat(n.updated_at, ':', md5(COALESCE(n.generated::text, '')), ':', md5(n.my_notes)) FROM notes n WHERE n.meeting_id = m.id),
    (SELECT concat(count(*), ':', max(t.id), ':', max(t.updated_at)) FROM transcript_lines t WHERE t.meeting_id = m.id),
    (SELECT concat(count(*), ':', max(s.updated_at)) FROM meeting_speakers s WHERE s.meeting_id = m.id),
    (SELECT string_agg(p.email || '=' || p.name, ',' ORDER BY p.email) FROM meeting_participants p WHERE p.meeting_id = m.id),
    (SELECT string_agg(s.email, ',' ORDER BY s.email) FROM meeting_shares s WHERE s.meeting_id = m.id)
  )) AS revision
  FROM meetings m WHERE m.id = $1`;

export async function listLegacyMeetings(db: Db, ownerId: string, after: string | null, scope: LegacyScope, limit: number = LEGACY_PAGE_SIZE): Promise<LegacyPage> {
  const pending = pendingSql(scope);
  const total = await db.query<{ total: number }>(`SELECT count(*)::int AS total FROM meetings m WHERE ${pending}`, [ownerId, CONVERTIBLE_STATES]);
  const page = await db.query<{ id: string }>(
    `SELECT m.id FROM meetings m
      WHERE ${pending}
        AND ($3::text IS NULL OR (m.started_at, m.id) < (SELECT c.started_at, c.id FROM meetings c WHERE c.id = $3))
      ORDER BY m.started_at DESC, m.id DESC
      LIMIT $4`,
    [ownerId, CONVERTIBLE_STATES, after, limit + 1],
  );
  const ids = page.rows.slice(0, limit).map((row) => row.id);
  return { ids, total: total.rows[0]?.total ?? 0, next: page.rows.length > limit ? (ids.at(-1) ?? null) : null };
}

async function lockLegacyRows(db: Db, meetingId: string): Promise<void> {
  for (const table of ["notes", "transcript_lines", "meeting_speakers", "meeting_participants", "meeting_shares"]) {
    await db.query(`SELECT 1 FROM ${table} WHERE meeting_id = $1 FOR SHARE`, [meetingId]);
  }
}

async function revisionOf(db: Db, meetingId: string): Promise<string> {
  const result = await db.query<{ revision: string }>(REVISION_SQL, [meetingId]);
  return result.rows[0]?.revision ?? "";
}

async function pendingMeeting(db: Db, meetingId: string, ownerId: string, lock: boolean, scope: LegacyScope): Promise<void> {
  const found = await db.query<{ owner_id: string; deleted_at: Date | null; state: string; sealed: boolean; too_long: boolean; unshared: boolean }>(
    `SELECT m.owner_id, m.deleted_at, m.state, EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) AS sealed, ${TOO_LONG_SQL} AS too_long, ${UNSHARED_SQL} AS unshared
       FROM meetings m WHERE m.id = $1${lock ? " FOR UPDATE OF m" : ""}`,
    [meetingId],
  );
  const row = found.rows[0];
  if (!row || row.deleted_at) throw notFound("Não encontrei essa reunião.");
  if (row.owner_id !== ownerId) throw forbidden("Só quem gravou a reunião tranca as reuniões antigas.");
  if (row.sealed) throw new HttpError(409, "already-sealed", "Essa reunião já está trancada no app.");
  if (!CONVERTIBLE_STATES.includes(row.state)) throw new HttpError(409, "not-ready", "Essa reunião ainda não terminou.");
  if (row.too_long) throw new HttpError(422, "too-long", "Essa reunião passa de um dia e fica no formato de hoje.");
  if (scope === "private" && !row.unshared) throw new HttpError(409, "shared", "Essa reunião está compartilhada e fica no formato de hoje por enquanto.");
}

export function legacySummary(generated: GeneratedNotes | null): string {
  if (!generated) return "";
  const notes = {
    summary: generated.summary ?? "",
    sections: (generated.sections ?? []).map((section) => ({ title: section.title, items: section.items.map((item) => ({ text: stripPrintRefs(item.text), mine: item.mine })) })),
    templateName: generated.templateName ?? "",
    model: generated.model ?? "",
    ...(generated.thermometer ? { thermometer: generated.thermometer } : {}),
  };
  return JSON.stringify(notes);
}

export function minuteOf(startMs: number): number {
  return Math.min(Math.floor(Math.max(startMs, 0) / MINUTE_MS), MINUTES_PER_DAY - 1);
}

export function legacyTranscript(lines: TranscriptLine[], startedAt: Date): { speakers: Record<string, string>; blocks: LegacyBlock[] } {
  const index = new Map<string, number>();
  const entries: { speaker: number; text: string; startMs: number }[] = [];
  for (const line of lines) {
    if (!line.text.trim()) continue;
    let speaker = index.get(line.speaker);
    if (speaker === undefined) {
      speaker = index.size;
      index.set(line.speaker, speaker);
    }
    entries.push({ speaker, text: line.text, startMs: Math.max(Date.parse(line.at) - startedAt.getTime(), 0) });
  }
  const minutes = new Map<number, { speaker: number; text: string; startMs: number }[]>();
  for (const entry of entries) {
    const minute = minuteOf(entry.startMs);
    const block = minutes.get(minute) ?? [];
    block.push(entry);
    minutes.set(minute, block);
  }
  const blocks = [...minutes.entries()]
    .sort(([left], [right]) => left - right)
    .map(([minute, entries]) => {
      const ordered = entries.map((entry, position) => ({ ...entry, position })).sort((left, right) => left.startMs - right.startMs || left.position - right.position);
      const block: LegacyLine[] = ordered.map((entry, position) => ({
        speaker: entry.speaker,
        text: entry.text,
        startMs: entry.startMs,
        endMs: Math.max(ordered[position + 1]?.startMs ?? entry.startMs, entry.startMs),
      }));
      return { minute, text: JSON.stringify(block) };
    });
  const speakers = Object.fromEntries([...index.entries()].map(([name, position]) => [String(position), name]));
  return { speakers, blocks };
}

async function legacyAudience(db: Db, meetingId: string, ownerId: string): Promise<LegacyRecipient[]> {
  const result = await db.query<{ email: string; key_version: number; share_transcript: boolean }>(
    `SELECT u.email, k.version AS key_version, m.share_transcript
       FROM meetings m
       JOIN users u ON u.id <> m.owner_id AND (
         (m.visibility = 'people' AND EXISTS (SELECT 1 FROM meeting_shares s WHERE s.meeting_id = m.id AND s.email = u.email))
         OR (m.visibility = 'folder' AND EXISTS (
           SELECT 1 FROM folders f
            WHERE f.id = m.folder_id AND f.deleted_at IS NULL
              AND (f.is_public OR EXISTS (
                SELECT 1 FROM folder_members fm WHERE fm.folder_id = f.id AND fm.user_id = u.id AND fm.removed_at IS NULL
              ))
         ))
       )
       CROSS JOIN LATERAL (SELECT max(version) AS version FROM user_keys WHERE user_id = u.id) k
      WHERE m.id = $1 AND m.owner_id = $2 AND k.version IS NOT NULL
      ORDER BY u.email`,
    [meetingId, ownerId],
  );
  return result.rows.map((row) => ({ email: row.email, keyVersion: row.key_version, kinds: row.share_transcript ? ["summary", "transcript"] : ["summary"] }));
}

async function legacySharedWith(db: Db, meetingId: string, ownerEmail: string): Promise<string[]> {
  const result = await db.query<{ email: string }>(
    `SELECT s.email FROM meeting_shares s JOIN meetings m ON m.id = s.meeting_id
      WHERE s.meeting_id = $1 AND m.visibility = 'people' AND s.email <> $2
      ORDER BY s.email`,
    [meetingId, normalizeEmail(ownerEmail)],
  );
  return result.rows.map((row) => row.email);
}

export async function readLegacyMeeting(db: Db, meetingId: string, owner: { id: string; email: string }, scope: LegacyScope): Promise<LegacyMeeting> {
  await pendingMeeting(db, meetingId, owner.id, false, scope);
  const meeting = await loadMeetingWithoutAccessCheck(db, meetingId);
  if (!meeting) throw notFound("Não encontrei essa reunião.");
  const revision = await revisionOf(db, meetingId);
  const note = await loadNote(db, meetingId);
  const lines = await listTranscriptLines(db, meetingId);
  const people = await noteParticipants(
    db,
    { id: meeting.id, speakers: await listSpeakers(db, meeting.id), ownerId: meeting.ownerId, ownerName: meeting.ownerName, ownerEmail: owner.email, ownerAvatarUrl: meeting.ownerAvatarUrl },
    { id: owner.id, email: owner.email },
    true,
  );
  const transcript = legacyTranscript(lines, meeting.startedAt);
  const fields: Partial<Record<SealedField, string>> = {};
  if (meeting.title.trim()) fields.title = meeting.title;
  if (people.length > 0) fields.participants = JSON.stringify(people.map((person) => ({ name: person.name, email: person.email })));
  const summary = legacySummary(note.generated);
  if (summary) fields.summary = summary;
  if (note.generated?.tasks?.length) fields.tasks = JSON.stringify(note.generated.tasks);
  if (Object.keys(transcript.speakers).length > 0) fields.speakers = JSON.stringify(transcript.speakers);
  if (note.myNotes.trim()) fields.ownerNotes = note.myNotes;
  return {
    id: meeting.id,
    revision,
    visibility: meeting.visibility,
    shareTranscript: meeting.shareTranscript,
    fields,
    blocks: transcript.blocks,
    audience: await legacyAudience(db, meetingId, owner.id),
    sharedWith: await legacySharedWith(db, meetingId, owner.email),
  };
}

export function parseSealedBlocks(value: unknown): SealedBlock[] {
  if (value === undefined) return [];
  if (!Array.isArray(value) || value.length > MINUTES_PER_DAY) throw badRequest("Envie os minutos da transcrição numa lista.", "invalid-blocks");
  const seen = new Set<number>();
  return value.map((item) => {
    const entry = item as { minute?: unknown; sealed?: unknown };
    const minute = entry?.minute;
    if (typeof minute !== "number" || !Number.isInteger(minute) || minute < 0 || minute >= MINUTES_PER_DAY || seen.has(minute)) {
      throw badRequest("Esse minuto não existe na reunião.", "invalid-minute");
    }
    if (!isSealedText(entry.sealed)) throw badRequest("O servidor só guarda transcrição cifrada no app.", "not-sealed");
    seen.add(minute);
    return { minute, sealed: entry.sealed };
  });
}

export function parseRevision(value: unknown): string {
  if (typeof value !== "string" || !/^[0-9a-f]{32}$/.test(value)) throw badRequest("Informe a versão da reunião que você leu.", "invalid-revision");
  return value;
}

export async function convertLegacyMeeting(pool: Pool, meetingId: string, owner: { id: string; email: string }, input: ConversionInput, scope: LegacyScope): Promise<{ fields: SealedField[]; wraps: number; blocks: number }> {
  const ownerKinds = new Set(input.wraps.filter((wrap) => wrap.email === normalizeEmail(owner.email)).map((wrap) => wrap.kind));
  if (OWNER_KINDS.some((kind) => !ownerKinds.has(kind))) throw badRequest("A reunião trancada precisa das três chaves do dono.", "owner-wraps-required");
  return withTransaction(pool, async (db) => {
    await pendingMeeting(db, meetingId, owner.id, true, scope);
    await lockLegacyRows(db, meetingId);
    if ((await revisionOf(db, meetingId)) !== input.revision) throw new HttpError(409, "changed", "A reunião mudou enquanto era trancada. Leia de novo.");
    const sealed = await sealMeetingIn(db, meetingId, owner, { fields: input.fields, wraps: input.wraps });
    if (input.blocks.length > 0) {
      await db.query(
        `INSERT INTO meeting_transcript_blocks (meeting_id, minute, sealed)
         SELECT $1, b.minute, b.sealed FROM unnest($2::int[], $3::text[]) AS b (minute, sealed)`,
        [meetingId, input.blocks.map((block) => block.minute), input.blocks.map((block) => block.sealed)],
      );
    }
    return { ...sealed, blocks: input.blocks.length };
  });
}
