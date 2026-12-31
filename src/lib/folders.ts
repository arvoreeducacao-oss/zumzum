import type { Pool } from "pg";
import { isAdmin, requireAdmin } from "./admin";
import { allowedDomains, describeDomains } from "./config";
import type { MeetingViewer } from "./authz";
import { withTransaction, type Db } from "./db";
import { dropRevokedWraps } from "./e2e-sharing";
import { photosByEmail } from "./directory";
import { badRequest, forbidden, notFound } from "./errors";
import { initialsOf, isAllowedEmail, normalizeEmail } from "./identity";
import type { MeetingParticipant } from "./meeting-participants";
import { ensureUser } from "./users";

const FOLDER_COLORS = ["a", "b", "c"] as const;

export type FolderMember = { userId: string; name: string; email: string; avatarUrl: string | null };

export type FolderActor = { id: string; email: string };

export type CreateFolderOptions = { isPublic?: boolean; joinCreator?: boolean };

function cleanName(rawName: string): string {
  const name = rawName.trim().slice(0, 60);
  if (!name) throw badRequest("Dê um nome para o time.");
  return name;
}

export async function createFolder(pool: Pool, creatorId: string, rawName: string, options: CreateFolderOptions = {}): Promise<string> {
  const name = cleanName(rawName);
  return withTransaction(pool, async (db) => {
    const existing = await db.query<{ total: number }>("SELECT count(*)::int AS total FROM folders");
    const color = FOLDER_COLORS[(existing.rows[0]?.total ?? 0) % FOLDER_COLORS.length] ?? "a";
    const created = await db.query<{ id: string }>(
      "INSERT INTO folders (name, color, created_by, is_public) VALUES ($1, $2, $3, $4) RETURNING id",
      [name, color, creatorId, options.isPublic === true],
    );
    const folderId = created.rows[0]?.id;
    if (!folderId) throw new Error("Não consegui criar o time.");
    if (options.joinCreator !== false) {
      await db.query("INSERT INTO folder_members (folder_id, user_id, added_by) VALUES ($1, $2, $2)", [folderId, creatorId]);
    }
    return folderId;
  });
}

export async function updateFolder(
  db: Db,
  folderId: string,
  actor: FolderActor,
  changes: { name?: string; isPublic?: boolean },
): Promise<void> {
  requireAdmin(actor);
  const name = changes.name === undefined ? null : cleanName(changes.name);
  const isPublic = changes.isPublic === undefined ? null : changes.isPublic;
  const result = await db.query(
    `UPDATE folders SET name = COALESCE($2, name), is_public = COALESCE($3, is_public)
     WHERE id = $1 AND deleted_at IS NULL`,
    [folderId, name, isPublic],
  );
  if (result.rowCount === 0) throw notFound("Não encontrei esse time.");
}

export async function archiveFolder(pool: Pool, folderId: string, actor: FolderActor): Promise<void> {
  requireAdmin(actor);
  await withTransaction(pool, async (db) => {
    const result = await db.query("UPDATE folders SET deleted_at = now() WHERE id = $1 AND deleted_at IS NULL", [folderId]);
    if (result.rowCount === 0) throw notFound("Não encontrei esse time.");
    await db.query("UPDATE users SET default_folder_id = NULL WHERE default_folder_id = $1", [folderId]);
  });
}

export async function listFolderMembers(db: Db, folderId: string): Promise<FolderMember[]> {
  const result = await db.query<{ user_id: string; name: string; email: string; avatar_url: string | null }>(
    `SELECT u.id AS user_id, u.name, u.email, u.avatar_url FROM folder_members fm
     JOIN users u ON u.id = fm.user_id
     WHERE fm.folder_id = $1 AND fm.removed_at IS NULL
     ORDER BY fm.created_at`,
    [folderId],
  );
  return result.rows.map((row) => ({ userId: row.user_id, name: row.name, email: row.email, avatarUrl: row.avatar_url }));
}

export async function addFolderMemberByEmail(db: Db, folderId: string, actor: FolderActor, rawEmail: string): Promise<FolderMember> {
  requireAdmin(actor);
  const email = normalizeEmail(rawEmail);
  const domains = allowedDomains();
  if (!email || !isAllowedEmail(email, domains)) {
    throw badRequest(`Use um e-mail de ${describeDomains(domains)}.`);
  }
  const folder = await db.query("SELECT 1 FROM folders WHERE id = $1 AND deleted_at IS NULL", [folderId]);
  if (folder.rows.length === 0) throw notFound("Não encontrei esse time.");
  const member = await ensureUser(db, { email, preferredName: null });
  await db.query(
    `INSERT INTO folder_members (folder_id, user_id, added_by) VALUES ($1, $2, $3)
     ON CONFLICT (folder_id, user_id) DO UPDATE SET removed_at = NULL, added_by = EXCLUDED.added_by`,
    [folderId, member.id, actor.id],
  );
  return { userId: member.id, name: member.name, email: member.email, avatarUrl: member.avatarUrl };
}

export async function removeFolderMember(pool: Pool, folderId: string, actor: FolderActor, memberUserId: string): Promise<void> {
  if (actor.id !== memberUserId && !isAdmin(actor.email)) {
    throw forbidden("Só quem administra o ZumZum tira gente do time.");
  }
  await withTransaction(pool, async (db) => {
    await db.query("SELECT 1 FROM folders WHERE id = $1 FOR UPDATE", [folderId]);
    await db.query(
      "UPDATE folder_members SET removed_at = now() WHERE folder_id = $1 AND user_id = $2 AND removed_at IS NULL",
      [folderId, memberUserId],
    );
    await db.query("UPDATE users SET default_folder_id = NULL WHERE id = $2 AND default_folder_id = $1", [folderId, memberUserId]);
    await dropRevokedWraps(db, { folderId });
  });
}

export type FolderForViewer = { id: string; name: string; color: string; isPublic: boolean; isMember: boolean; meetingCount: number };

export async function loadFolderForViewer(db: Db, folderId: string, userId: string, viewerIsAdmin = false): Promise<FolderForViewer | null> {
  const result = await db.query<{ id: string; name: string; color: string; is_public: boolean; is_member: boolean; meeting_count: number }>(
    `SELECT f.id, f.name, f.color, f.is_public, (fm.user_id IS NOT NULL) AS is_member,
       (SELECT count(*)::int FROM meetings m
         WHERE m.folder_id = f.id AND m.visibility = 'folder' AND m.deleted_at IS NULL) AS meeting_count
     FROM folders f
     LEFT JOIN folder_members fm ON fm.folder_id = f.id AND fm.user_id = $2 AND fm.removed_at IS NULL
     WHERE f.id = $1 AND f.deleted_at IS NULL AND (fm.user_id IS NOT NULL OR f.is_public OR $3)`,
    [folderId, userId, viewerIsAdmin],
  );
  const row = result.rows[0];
  return row
    ? { id: row.id, name: row.name, color: row.color, isPublic: row.is_public, isMember: row.is_member, meetingCount: row.meeting_count }
    : null;
}

export type AdminTeam = {
  id: string;
  name: string;
  color: string;
  isPublic: boolean;
  meetingCount: number;
  members: FolderMember[];
};

export async function listTeamsForAdmin(db: Db, actor: FolderActor): Promise<AdminTeam[]> {
  requireAdmin(actor);
  const teams = await db.query<{ id: string; name: string; color: string; is_public: boolean; meeting_count: number }>(
    `SELECT f.id, f.name, f.color, f.is_public,
       (SELECT count(*)::int FROM meetings m
         WHERE m.folder_id = f.id AND m.visibility = 'folder' AND m.deleted_at IS NULL) AS meeting_count
     FROM folders f WHERE f.deleted_at IS NULL ORDER BY lower(f.name), f.created_at`,
  );
  const members = await db.query<{ folder_id: string; user_id: string; name: string; email: string; avatar_url: string | null }>(
    `SELECT fm.folder_id, u.id AS user_id, u.name, u.email, u.avatar_url FROM folder_members fm
     JOIN users u ON u.id = fm.user_id
     JOIN folders f ON f.id = fm.folder_id AND f.deleted_at IS NULL
     WHERE fm.removed_at IS NULL
     ORDER BY lower(u.name)`,
  );
  return teams.rows.map((team) => ({
    id: team.id,
    name: team.name,
    color: team.color,
    isPublic: team.is_public,
    meetingCount: team.meeting_count,
    members: members.rows
      .filter((member) => member.folder_id === team.id)
      .map((member) => ({ userId: member.user_id, name: member.name, email: member.email, avatarUrl: member.avatar_url })),
  }));
}

export async function teamFolderExists(db: Db, folderId: string): Promise<boolean> {
  const result = await db.query("SELECT 1 FROM folders WHERE id = $1", [folderId]);
  return result.rows.length > 0;
}

export type TeamAccess = { isPublic: boolean; memberCount: number; people: MeetingParticipant[] };

const TEAM_FACE_PEOPLE = 4;

export async function teamAccessOf(db: Db, folderIds: (string | null)[], viewer: MeetingViewer): Promise<Map<string, TeamAccess>> {
  const ids = [...new Set(folderIds.filter((id): id is string => Boolean(id)))];
  const access = new Map<string, TeamAccess>();
  if (ids.length === 0) return access;
  const result = await db.query<{ folder_id: string; is_public: boolean; user_id: string | null; name: string | null; email: string | null; avatar_url: string | null }>(
    `SELECT f.id AS folder_id, f.is_public, u.id AS user_id, u.name, u.email, u.avatar_url
     FROM folders f
     LEFT JOIN folder_members fm ON fm.folder_id = f.id AND fm.removed_at IS NULL
     LEFT JOIN users u ON u.id = fm.user_id
     WHERE f.id = ANY($1::uuid[]) AND f.deleted_at IS NULL
     ORDER BY f.id, (u.id = $2) DESC NULLS LAST, fm.created_at`,
    [ids, viewer.id],
  );
  const photos = await photosByEmail(db, result.rows.map((row) => row.email));
  const memberOf = new Set(result.rows.filter((row) => row.user_id === viewer.id).map((row) => row.folder_id));
  const seesEveryTeam = isAdmin(viewer.email);
  for (const row of result.rows) {
    if (!row.is_public && !memberOf.has(row.folder_id) && !seesEveryTeam) continue;
    const entry = access.get(row.folder_id) ?? { isPublic: row.is_public, memberCount: 0, people: [] };
    if (row.user_id) {
      entry.memberCount += 1;
      if (entry.people.length < TEAM_FACE_PEOPLE) {
        const email = (row.email ?? "").toLowerCase();
        entry.people.push({ name: row.name ?? "", initials: initialsOf(row.name ?? ""), photoUrl: row.avatar_url ?? photos.get(email) ?? null, isViewer: row.user_id === viewer.id });
      }
    }
    access.set(row.folder_id, entry);
  }
  return access;
}
