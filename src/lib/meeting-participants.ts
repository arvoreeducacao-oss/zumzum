import type { Pool } from "pg";
import type { MeetingViewer } from "./authz";
import type { AgendaAttendee } from "./calendar/agenda-items";
import { meetingCiphers, readerOf } from "./content";
import { withTransaction, type Db } from "./db";
import { photosByEmail } from "./directory";
import { initialsOf } from "./identity";
import { isSelfCaption } from "./notes/caption-names";
import { isAnonymousSpeaker } from "./notes/speakers";
import { isMixedSpeakerLabel } from "./route-helpers";
import { sealedReceiptsOf, type SealedReceipt } from "./sealed-capture";

export type MeetingParticipant = { name: string; initials: string; photoUrl: string | null; isViewer: boolean };

export type NoteParticipant = MeetingParticipant & { email: string | null; recorded: boolean; spoke: boolean; added: boolean; invited: boolean; receivedAt?: string };

export type AddedParticipant = { email: string; name: string };

export const MAX_ADDED_PARTICIPANTS = 50;

export type AgendaViewer = { name: string; email: string; avatarUrl: string | null };

export function agendaParticipants(attendees: AgendaAttendee[], viewer: AgendaViewer, photos: Map<string, string>): MeetingParticipant[] {
  const self: MeetingParticipant = {
    name: viewer.name,
    initials: initialsOf(viewer.name),
    photoUrl: viewer.avatarUrl ?? photos.get(viewer.email.toLowerCase()) ?? null,
    isViewer: true,
  };
  return [self, ...attendees.map((person) => ({ name: person.name, initials: initialsOf(person.name), photoUrl: photos.get(person.email) ?? null, isViewer: false }))];
}

export type ParticipantSource = {
  id: string;
  speakers: string[];
  ownerId: string;
  ownerName: string;
  ownerEmail: string;
  ownerAvatarUrl: string | null;
};

type SpeakerIdentityRow = { meeting_id: string; speaker: string; user_id: string | null; email: string | null };

type AddedParticipantRow = { meeting_id: string; email: string; name: string; invited: boolean; live: boolean };

const LIVE_STATES = ["recording", "summarizing"];

export function isNamedSpeaker(speaker: string): boolean {
  return speaker.trim() !== "" && !isAnonymousSpeaker(speaker) && !isMixedSpeakerLabel(speaker);
}

async function detailedParticipantsOf(db: Db, meetings: ParticipantSource[], viewer: MeetingViewer, includeSilentOwner: boolean): Promise<Map<string, NoteParticipant[]>> {
  const participants = new Map<string, NoteParticipant[]>();
  if (meetings.length === 0) return participants;
  const identities = await db.query<SpeakerIdentityRow>(
    `SELECT ms.meeting_id, ms.speaker, ms.user_id, lower(COALESCE(u.email, ms.email)) AS email
     FROM meeting_speakers ms
     LEFT JOIN users u ON u.id = ms.user_id
     WHERE ms.meeting_id = ANY($1::text[])`,
    [meetings.map((meeting) => meeting.id)],
  );
  const ciphers = await meetingCiphers(
    db,
    identities.rows.map((identity) => identity.meeting_id),
  );
  const byMeeting = new Map<string, Map<string, SpeakerIdentityRow>>();
  for (const identity of identities.rows) {
    const known = byMeeting.get(identity.meeting_id) ?? new Map<string, SpeakerIdentityRow>();
    known.set(readerOf(ciphers, identity.meeting_id).open(identity.speaker), identity);
    byMeeting.set(identity.meeting_id, known);
  }
  const added = await db.query<AddedParticipantRow>(
    `SELECT mp.meeting_id, mp.email, mp.name, mp.added_by IS NULL AS invited, m.state = ANY($2::text[]) AS live
     FROM meeting_participants mp
     JOIN meetings m ON m.id = mp.meeting_id
     WHERE mp.meeting_id = ANY($1::text[])
     ORDER BY mp.created_at, mp.email`,
    [meetings.map((meeting) => meeting.id), LIVE_STATES],
  );
  const addedByMeeting = new Map<string, AddedParticipantRow[]>();
  for (const row of added.rows) addedByMeeting.set(row.meeting_id, [...(addedByMeeting.get(row.meeting_id) ?? []), row]);
  const photos = await photosByEmail(db, [
    ...identities.rows.map((identity) => identity.email),
    ...meetings.map((meeting) => meeting.ownerEmail),
    ...added.rows.map((row) => row.email),
  ]);
  const viewerEmail = viewer.email.trim().toLowerCase();
  for (const meeting of meetings) {
    const known = byMeeting.get(meeting.id);
    const ownerEmail = meeting.ownerEmail.trim().toLowerCase();
    const owner: NoteParticipant = {
      name: meeting.ownerName,
      initials: initialsOf(meeting.ownerName),
      photoUrl: meeting.ownerAvatarUrl ?? photos.get(ownerEmail) ?? null,
      isViewer: meeting.ownerId === viewer.id,
      email: ownerEmail || null,
      recorded: true,
      spoke: false,
      added: false,
      invited: false,
    };
    const ownerName = meeting.ownerName.trim().toLowerCase();
    const people: NoteParticipant[] = [];
    const seen = new Set<string>();
    for (const speaker of meeting.speakers.filter(isNamedSpeaker)) {
      const identity = known?.get(speaker);
      const email = identity?.email ?? null;
      const isOwner = isSelfCaption(speaker) || identity?.user_id === meeting.ownerId || email === ownerEmail || speaker.trim().toLowerCase() === ownerName;
      const key = isOwner ? "owner" : (email ?? speaker.trim().toLowerCase());
      if (seen.has(key)) continue;
      seen.add(key);
      people.push(
        isOwner
          ? { ...owner, spoke: true }
          : {
              name: speaker,
              initials: initialsOf(speaker),
              photoUrl: email ? (photos.get(email) ?? null) : null,
              isViewer: identity?.user_id === viewer.id || (email !== null && email === viewerEmail),
              email,
              recorded: false,
              spoke: true,
              added: false,
              invited: false,
            },
      );
    }
    const withOwner = people.some((person) => person.recorded) ? people : [owner, ...people];
    const listed = people.length === 0 || includeSilentOwner ? withOwner : people;
    const listedEmails = new Set([ownerEmail, ...listed.map((person) => person.email)].filter((email): email is string => Boolean(email)));
    const unlinkedNames = new Set(listed.filter((person) => !person.email).map((person) => person.name.trim().toLowerCase()));
    const voicesWithoutName = meeting.speakers.some((speaker) => speaker.trim() !== "" && isAnonymousSpeaker(speaker));
    const addedPeople = (addedByMeeting.get(meeting.id) ?? [])
      .filter((row) => !row.invited || row.live || voicesWithoutName)
      .filter((row) => !listedEmails.has(row.email) && !unlinkedNames.has(row.name.trim().toLowerCase()))
      .map((row) => ({
        name: row.name,
        initials: initialsOf(row.name),
        photoUrl: photos.get(row.email) ?? null,
        isViewer: row.email === viewerEmail,
        email: row.email,
        recorded: false,
        spoke: false,
        added: !row.invited,
        invited: row.invited,
      }));
    participants.set(meeting.id, [...listed, ...addedPeople]);
  }
  return participants;
}

export async function participantsOf(db: Db, meetings: ParticipantSource[], viewer: MeetingViewer): Promise<Map<string, MeetingParticipant[]>> {
  const detailed = await detailedParticipantsOf(db, meetings, viewer, false);
  return new Map([...detailed].map(([meetingId, people]) => [meetingId, people.map(({ name, initials, photoUrl, isViewer }) => ({ name, initials, photoUrl, isViewer }))]));
}

export function withReceipts(people: NoteParticipant[], receipts: SealedReceipt[], viewerEmail: string): NoteParticipant[] {
  const merged = [...people];
  for (const receipt of receipts) {
    const receivedAt = receipt.deliveredAt.toISOString();
    const index = merged.findIndex((person) => person.email === receipt.email);
    const known = index >= 0 ? merged[index] : undefined;
    if (known) {
      merged[index] = { ...known, receivedAt };
      continue;
    }
    const name = receipt.name || receipt.email;
    merged.push({ name, initials: initialsOf(name), photoUrl: null, isViewer: receipt.email === viewerEmail, email: receipt.email, recorded: false, spoke: false, added: false, invited: false, receivedAt });
  }
  return merged;
}

export async function noteParticipants(db: Db, meeting: ParticipantSource, viewer: MeetingViewer, withEmail: boolean): Promise<NoteParticipant[]> {
  const people = [...((await detailedParticipantsOf(db, [meeting], viewer, true)).get(meeting.id) ?? [])].sort((first, second) => Number(second.recorded) - Number(first.recorded));
  if (!withEmail) return people.map((person) => ({ ...person, email: null }));
  const receipts = viewer.id === meeting.ownerId ? await sealedReceiptsOf(db, meeting.id) : [];
  return receipts.length > 0 ? withReceipts(people, receipts, viewer.email.trim().toLowerCase()) : people;
}

export async function addMeetingParticipant(pool: Pool, meetingId: string, person: AddedParticipant, actorId: string): Promise<"added" | "already" | "full"> {
  return withTransaction(pool, async (db) => {
    await db.query("SELECT id FROM meetings WHERE id = $1 FOR UPDATE", [meetingId]);
    const count = await db.query<{ total: number }>("SELECT count(*)::int AS total FROM meeting_participants WHERE meeting_id = $1 AND added_by IS NOT NULL", [meetingId]);
    if ((count.rows[0]?.total ?? 0) >= MAX_ADDED_PARTICIPANTS) return "full";
    const inserted = await db.query(
      `INSERT INTO meeting_participants (meeting_id, email, name, added_by) VALUES ($1, $2, $3, $4)
       ON CONFLICT (meeting_id, email) DO UPDATE SET added_by = EXCLUDED.added_by, created_at = now()
       WHERE meeting_participants.added_by IS NULL`,
      [meetingId, person.email, person.name, actorId],
    );
    return inserted.rowCount === 1 ? "added" : "already";
  });
}

export async function removeMeetingParticipant(db: Db, meetingId: string, email: string): Promise<boolean> {
  const removed = await db.query("DELETE FROM meeting_participants WHERE meeting_id = $1 AND email = $2", [meetingId, email]);
  return (removed.rowCount ?? 0) > 0;
}
