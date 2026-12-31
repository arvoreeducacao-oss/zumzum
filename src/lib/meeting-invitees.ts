import type { Pool } from "pg";
import { loadAgendaEvent, loadAgendaForDay } from "./calendar/agenda";
import type { AgendaAttendee, AgendaItem } from "./calendar/agenda-items";
import { calendarSettings } from "./calendar/settings";
import { userCipherForWrite } from "./content";
import type { Db } from "./db";
import { normalizeEmail } from "./identity";

export const MAX_INVITEES = 50;

export type InviteeOwner = { id: string; email: string };

export async function saveInvitees(db: Db, meetingId: string, ownerEmail: string, attendees: AgendaAttendee[]): Promise<number> {
  const owner = normalizeEmail(ownerEmail);
  const seen = new Set<string>();
  const invitees: AgendaAttendee[] = [];
  for (const attendee of attendees) {
    const email = normalizeEmail(attendee.email);
    if (!email || email === owner || seen.has(email)) continue;
    seen.add(email);
    invitees.push({ email, name: attendee.name.trim() });
    if (invitees.length >= MAX_INVITEES) break;
  }
  if (invitees.length === 0) return 0;
  const inserted = await db.query(
    `INSERT INTO meeting_participants (meeting_id, email, name, added_by)
     SELECT $1, invitee.email, invitee.name, NULL FROM unnest($2::text[], $3::text[]) AS invitee(email, name)
     ON CONFLICT (meeting_id, email) DO NOTHING`,
    [meetingId, invitees.map((invitee) => invitee.email), invitees.map((invitee) => invitee.name)],
  );
  return inserted.rowCount ?? 0;
}

export async function linkEventToMeeting(db: Db, userId: string, eventId: string, meetingId: string, event: { title: string; startsAt: string | null }): Promise<void> {
  const cipher = await userCipherForWrite(db, userId);
  await db.query(
    `INSERT INTO meeting_preparations (user_id, event_id, title, starts_at, meeting_id)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (user_id, event_id) DO UPDATE SET meeting_id = EXCLUDED.meeting_id, updated_at = now()
     WHERE meeting_preparations.meeting_id IS NULL`,
    [userId, eventId, cipher.seal(event.title), event.startsAt, meetingId],
  );
}

export async function rememberInvitees(pool: Pool, owner: InviteeOwner, eventId: string, meetingId: string, now: Date = new Date()): Promise<number> {
  const agenda = await loadAgendaEvent(pool, owner.id, calendarSettings(), eventId, now);
  const item = agenda.state === "ready" ? agenda.item : null;
  await linkEventToMeeting(pool, owner.id, eventId, meetingId, { title: item?.title ?? "", startsAt: item?.startsAt ?? null });
  return item ? saveInvitees(pool, meetingId, owner.email, item.attendees) : 0;
}

export function rememberInviteesLater(pool: Pool, owner: InviteeOwner, eventId: string, meetingId: string): void {
  void rememberInvitees(pool, owner, eventId, meetingId).catch((error) => console.error(`[aveia] could not read the invitees of ${meetingId}`, error));
}

const EARLY_START_MILLISECONDS = 15 * 60 * 1000;

export function eventAt(items: AgendaItem[], at: Date): AgendaItem | null {
  const time = at.getTime();
  const distance = (item: AgendaItem) => Math.abs(Date.parse(item.startsAt) - time);
  const open = items.filter((item) => item.attendees.length > 0 && Date.parse(item.startsAt) - EARLY_START_MILLISECONDS <= time && time < Date.parse(item.endsAt));
  if (open.length === 0) return null;
  return open.reduce((best, item) => (distance(item) < distance(best) ? item : best));
}

async function withDirectoryNames(db: Db, attendees: AgendaAttendee[]): Promise<AgendaAttendee[]> {
  if (attendees.length === 0) return attendees;
  const found = await db.query<{ email: string; name: string }>("SELECT email, name FROM directory_people WHERE email = ANY($1::text[]) AND name <> ''", [
    attendees.map((attendee) => attendee.email),
  ]);
  const names = new Map(found.rows.map((row) => [row.email, row.name]));
  return attendees.map((attendee) => ({ email: attendee.email, name: names.get(attendee.email) ?? attendee.name }));
}

export async function meetingAttendees(pool: Pool, meetingId: string, now: Date = new Date()): Promise<AgendaAttendee[]> {
  const found = await pool.query<{ owner_id: string; started_at: Date; event_id: string | null }>(
    `SELECT m.owner_id, m.started_at, p.event_id FROM meetings m
     LEFT JOIN meeting_preparations p ON p.meeting_id = m.id AND p.user_id = m.owner_id
     WHERE m.id = $1
     LIMIT 1`,
    [meetingId],
  );
  const meeting = found.rows[0];
  if (!meeting) return [];
  const settings = calendarSettings();
  if (meeting.event_id) {
    const agenda = await loadAgendaEvent(pool, meeting.owner_id, settings, meeting.event_id, now);
    return withDirectoryNames(pool, agenda.state === "ready" ? (agenda.item?.attendees ?? []) : []);
  }
  const day = await loadAgendaForDay(pool, meeting.owner_id, settings, meeting.started_at, now);
  return withDirectoryNames(pool, day.state === "ready" ? (eventAt(day.items, meeting.started_at)?.attendees ?? []) : []);
}
