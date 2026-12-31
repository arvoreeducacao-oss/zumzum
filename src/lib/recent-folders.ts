import type { Db } from "./db";

export const FEATURED_FOLDER_LIMIT = 3;
export const REMEMBERED_FOLDER_LIMIT = 10;

type FolderForFeature = { id: string; isMember: boolean };

export function parseRecentFolderIds(raw: unknown): string[] {
  return Array.isArray(raw) ? raw.filter((id): id is string => typeof id === "string") : [];
}

export function withFolderVisit(recentIds: string[], folderId: string): string[] {
  return [folderId, ...recentIds.filter((id) => id !== folderId)].slice(0, REMEMBERED_FOLDER_LIMIT);
}

export function featuredFolderIds(folders: FolderForFeature[], recentIds: string[], seesEveryTeam: boolean): string[] {
  const everyId = folders.map((folder) => folder.id);
  if (!seesEveryTeam || folders.length <= FEATURED_FOLDER_LIMIT + 1) return everyId;
  const visible = new Set(everyId);
  const recent = recentIds.filter((id) => visible.has(id));
  const members = folders.filter((folder) => folder.isMember).map((folder) => folder.id);
  const featured = [...new Set([...recent, ...members])].slice(0, FEATURED_FOLDER_LIMIT);
  return featured.length > 0 ? featured : everyId;
}

export async function loadRecentFolderIds(db: Db, userId: string): Promise<string[]> {
  const result = await db.query<{ ids: unknown }>("SELECT preferences -> 'recentFolderIds' AS ids FROM users WHERE id = $1", [userId]);
  return parseRecentFolderIds(result.rows[0]?.ids);
}

export async function rememberFolderVisit(db: Db, userId: string, folderId: string): Promise<void> {
  const recentIds = await loadRecentFolderIds(db, userId);
  if (recentIds[0] === folderId) return;
  await db.query("UPDATE users SET preferences = preferences || jsonb_build_object('recentFolderIds', $2::jsonb) WHERE id = $1", [
    userId,
    JSON.stringify(withFolderVisit(recentIds, folderId)),
  ]);
}
