import { isAdmin } from "./admin";
import { readableMeetingSql, type MeetingViewer } from "./authz";
import type { Db } from "./db";
import { badRequest, notFound } from "./errors";
import { readMeetingAs } from "./meetings";

export const PERSONAL_FOLDER_NAME_CHARS = 60;

const UNIQUE_VIOLATION = "23505";

export type PersonalFolder = { id: string; name: string; meetingCount: number };

export type PersonalFolderChoice = PersonalFolder & { holdsMeeting: boolean };

export function plainFolderName(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
}

function cleanFolderName(rawName: string): string {
  const name = rawName.replace(/\s+/g, " ").trim().slice(0, PERSONAL_FOLDER_NAME_CHARS).trim();
  if (!name) throw badRequest("Dê um nome para a pasta.");
  return name;
}

function isUniqueViolation(error: unknown): boolean {
  return typeof error === "object" && error !== null && (error as { code?: unknown }).code === UNIQUE_VIOLATION;
}

function meetingCountSql(viewer: MeetingViewer): string {
  return `(SELECT count(*)::int FROM personal_folder_meetings pfm
     JOIN meetings m ON m.id = pfm.meeting_id
     WHERE pfm.folder_id = pf.id AND ${readableMeetingSql("$1", isAdmin(viewer.email))})`;
}

export async function listPersonalFolders(db: Db, viewer: MeetingViewer): Promise<PersonalFolder[]> {
  const result = await db.query<{ id: string; name: string; meeting_count: number }>(
    `SELECT pf.id, pf.name, ${meetingCountSql(viewer)} AS meeting_count
     FROM personal_folders pf
     WHERE pf.owner_id = $1
     ORDER BY pf.plain_name, pf.created_at`,
    [viewer.id],
  );
  return result.rows.map((row) => ({ id: row.id, name: row.name, meetingCount: row.meeting_count }));
}

export async function listPersonalFolderChoices(db: Db, viewer: MeetingViewer, meetingId: string): Promise<PersonalFolderChoice[]> {
  const result = await db.query<{ id: string; name: string; meeting_count: number; holds_meeting: boolean }>(
    `SELECT pf.id, pf.name, ${meetingCountSql(viewer)} AS meeting_count,
       EXISTS (SELECT 1 FROM personal_folder_meetings held WHERE held.folder_id = pf.id AND held.meeting_id = $2) AS holds_meeting
     FROM personal_folders pf
     WHERE pf.owner_id = $1
     ORDER BY GREATEST(pf.created_at, (SELECT max(used.added_at) FROM personal_folder_meetings used WHERE used.folder_id = pf.id)) DESC,
       pf.plain_name`,
    [viewer.id, meetingId],
  );
  return result.rows.map((row) => ({ id: row.id, name: row.name, meetingCount: row.meeting_count, holdsMeeting: row.holds_meeting }));
}

export async function loadPersonalFolder(db: Db, folderId: string, ownerId: string): Promise<{ id: string; name: string } | null> {
  const result = await db.query<{ id: string; name: string }>("SELECT id, name FROM personal_folders WHERE id = $1 AND owner_id = $2", [
    folderId,
    ownerId,
  ]);
  return result.rows[0] ?? null;
}

export async function createPersonalFolder(db: Db, ownerId: string, rawName: string): Promise<{ id: string; created: boolean }> {
  const name = cleanFolderName(rawName);
  const plainName = plainFolderName(name);
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO personal_folders (owner_id, name, plain_name) VALUES ($1, $2, $3)
     ON CONFLICT (owner_id, plain_name) DO NOTHING RETURNING id`,
    [ownerId, name, plainName],
  );
  const createdId = inserted.rows[0]?.id;
  if (createdId) return { id: createdId, created: true };
  const existing = await db.query<{ id: string }>("SELECT id FROM personal_folders WHERE owner_id = $1 AND plain_name = $2", [ownerId, plainName]);
  const existingId = existing.rows[0]?.id;
  if (!existingId) throw new Error("Não consegui criar a pasta.");
  return { id: existingId, created: false };
}

export async function renamePersonalFolder(db: Db, folderId: string, ownerId: string, rawName: string): Promise<void> {
  const name = cleanFolderName(rawName);
  try {
    const result = await db.query("UPDATE personal_folders SET name = $3, plain_name = $4 WHERE id = $1 AND owner_id = $2", [
      folderId,
      ownerId,
      name,
      plainFolderName(name),
    ]);
    if (result.rowCount === 0) throw notFound("Não encontrei essa pasta.");
  } catch (error) {
    if (isUniqueViolation(error)) throw badRequest("Você já tem uma pasta com esse nome. Escolha outro.");
    throw error;
  }
}

export async function deletePersonalFolder(db: Db, folderId: string, ownerId: string): Promise<void> {
  const result = await db.query("DELETE FROM personal_folders WHERE id = $1 AND owner_id = $2", [folderId, ownerId]);
  if (result.rowCount === 0) throw notFound("Não encontrei essa pasta.");
}

export async function addMeetingToPersonalFolder(db: Db, folderId: string, meetingId: string, viewer: MeetingViewer): Promise<void> {
  const folder = await loadPersonalFolder(db, folderId, viewer.id);
  if (!folder) throw notFound("Não encontrei essa pasta.");
  const found = await readMeetingAs(db, meetingId, viewer);
  if (!found || found.access.inTrash) throw notFound("Não encontrei essa reunião.");
  await db.query(
    "INSERT INTO personal_folder_meetings (folder_id, meeting_id) VALUES ($1, $2) ON CONFLICT (folder_id, meeting_id) DO NOTHING",
    [folderId, meetingId],
  );
}

export async function removeMeetingFromPersonalFolder(db: Db, folderId: string, meetingId: string, ownerId: string): Promise<void> {
  const folder = await loadPersonalFolder(db, folderId, ownerId);
  if (!folder) throw notFound("Não encontrei essa pasta.");
  await db.query("DELETE FROM personal_folder_meetings WHERE folder_id = $1 AND meeting_id = $2", [folderId, meetingId]);
}
