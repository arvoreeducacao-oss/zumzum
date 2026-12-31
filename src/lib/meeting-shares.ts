import type { Db } from "./db";
import { participantNames } from "./faces";
import { isAllowedEmail, normalizeEmail } from "./identity";

export const MAX_SHARE_PEOPLE = 50;

export type SharePerson = { email: string; name: string; avatarUrl: string | null; sharedBy: string | null };

export type SharePersonView = { email: string; name: string; avatarUrl: string | null; canRemove: boolean };

type SharePersonRow = { meeting_id: string; email: string; name: string | null; avatar_url: string | null; shared_by: string | null };

export class ShareEmailsRefused extends Error {}

export const PARTICIPANT_ADDS_PEOPLE_ONLY = "Quem é dono da reunião escolhe quem pode ver. Você pode adicionar pessoas.";
export const PARTICIPANT_REMOVES_OWN_ONLY = "Você só pode tirar as pessoas que você adicionou.";

export function cleanShareEmails(value: unknown, domains: string[], ownerEmail: string): string[] {
  if (!Array.isArray(value)) throw new ShareEmailsRefused("Escolha pelo menos uma pessoa.");
  const owner = normalizeEmail(ownerEmail);
  const emails: string[] = [];
  for (const raw of value) {
    const email = typeof raw === "string" ? normalizeEmail(raw) : null;
    if (!email) throw new ShareEmailsRefused("Um dos e-mails não parece válido.");
    if (!isAllowedEmail(email, domains)) throw new ShareEmailsRefused("Só dá para escolher pessoas da organização.");
    if (email === owner || emails.includes(email)) continue;
    emails.push(email);
  }
  if (emails.length === 0) throw new ShareEmailsRefused("Escolha pelo menos uma pessoa.");
  if (emails.length > MAX_SHARE_PEOPLE) throw new ShareEmailsRefused(`Escolha até ${MAX_SHARE_PEOPLE} pessoas.`);
  return emails;
}

export async function sharePeopleOf(db: Db, meetingIds: string[]): Promise<Map<string, SharePerson[]>> {
  const ids = [...new Set(meetingIds)];
  const people = new Map<string, SharePerson[]>();
  if (ids.length === 0) return people;
  const result = await db.query<SharePersonRow>(
    `SELECT ms.meeting_id, ms.email, ms.shared_by,
            COALESCE(NULLIF(u.name, ''), NULLIF(dp.name, '')) AS name,
            COALESCE(u.avatar_url, dp.photo_url) AS avatar_url
     FROM meeting_shares ms
     LEFT JOIN users u ON lower(u.email) = ms.email
     LEFT JOIN directory_people dp ON dp.email = ms.email
     WHERE ms.meeting_id = ANY($1::text[])
     ORDER BY ms.meeting_id, ms.created_at, ms.email`,
    [ids],
  );
  for (const row of result.rows) {
    const list = people.get(row.meeting_id) ?? [];
    list.push({ email: row.email, name: row.name ?? "", avatarUrl: row.avatar_url, sharedBy: row.shared_by });
    people.set(row.meeting_id, list);
  }
  return people;
}

export function sharePersonFor(person: SharePerson, viewerId: string, viewerOwns: boolean): SharePersonView {
  return { email: person.email, name: person.name, avatarUrl: person.avatarUrl, canRemove: viewerOwns || person.sharedBy === viewerId };
}

export async function listMeetingShares(db: Db, meetingId: string): Promise<SharePerson[]> {
  return (await sharePeopleOf(db, [meetingId])).get(meetingId) ?? [];
}

export async function isSharedWith(db: Db, meetingId: string, email: string): Promise<boolean> {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const result = await db.query("SELECT 1 FROM meeting_shares WHERE meeting_id = $1 AND email = $2", [meetingId, normalized]);
  return result.rows.length > 0;
}

export function sharedWithLabel(people: SharePerson[]): string {
  return participantNames(people.map((person) => person.name || person.email));
}

export async function changeParticipantShares(db: Db, meetingId: string, participantId: string, emails: string[]): Promise<void> {
  const meeting = await db.query<{ visibility: string }>("SELECT visibility FROM meetings WHERE id = $1 AND deleted_at IS NULL FOR UPDATE", [meetingId]);
  if (meeting.rows[0]?.visibility !== "people") throw new ShareEmailsRefused(PARTICIPANT_ADDS_PEOPLE_ONLY);
  const current = await db.query<{ email: string; shared_by: string | null }>("SELECT email, shared_by FROM meeting_shares WHERE meeting_id = $1", [meetingId]);
  const wanted = new Set(emails);
  const dropped = current.rows.filter((row) => !wanted.has(row.email));
  if (dropped.some((row) => row.shared_by !== participantId)) throw new ShareEmailsRefused(PARTICIPANT_REMOVES_OWN_ONLY);
  const known = new Set(current.rows.map((row) => row.email));
  const added = emails.filter((email) => !known.has(email));
  if (dropped.length === 0 && added.length === 0) return;
  await db.query("DELETE FROM meeting_shares WHERE meeting_id = $1 AND email = ANY($2::text[]) AND shared_by = $3", [meetingId, dropped.map((row) => row.email), participantId]);
  await db.query(
    `INSERT INTO meeting_shares (meeting_id, email, shared_by)
     SELECT $1, chosen.email, $3 FROM unnest($2::text[]) AS chosen(email)
     ON CONFLICT (meeting_id, email) DO NOTHING`,
    [meetingId, added, participantId],
  );
  await db.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [meetingId]);
}
