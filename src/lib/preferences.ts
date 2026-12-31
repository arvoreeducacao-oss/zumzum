import type { Pool } from "pg";

export type TranscriberChoice = "server" | "elevenlabs";

export type Preferences = { transcriber: TranscriberChoice };

export const DEFAULT_PREFERENCES: Preferences = { transcriber: "elevenlabs" };

export function parsePreferences(raw: unknown): Preferences {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return { transcriber: record.transcriber === "server" ? "server" : DEFAULT_PREFERENCES.transcriber };
}

export async function loadPreferences(pool: Pool, userId: string): Promise<Preferences> {
  const result = await pool.query<{ preferences: unknown }>("SELECT preferences FROM users WHERE id = $1", [userId]);
  return parsePreferences(result.rows[0]?.preferences);
}

export async function savePreferences(pool: Pool, userId: string, preferences: Preferences): Promise<void> {
  await pool.query("UPDATE users SET preferences = preferences || $2::jsonb WHERE id = $1", [userId, JSON.stringify(preferences)]);
}

export async function hasSeenTour(pool: Pool, userId: string): Promise<boolean> {
  const result = await pool.query<{ seen: boolean }>("SELECT preferences ? 'tourSeenAt' AS seen FROM users WHERE id = $1", [userId]);
  return result.rows[0]?.seen === true;
}

export async function markTourSeen(pool: Pool, userId: string, now: Date = new Date()): Promise<void> {
  await pool.query("UPDATE users SET preferences = preferences || jsonb_build_object('tourSeenAt', $2::text) WHERE id = $1", [
    userId,
    now.toISOString(),
  ]);
}

export async function hasDismissedGranolaNotice(pool: Pool, userId: string): Promise<boolean> {
  const result = await pool.query<{ dismissed: boolean }>("SELECT preferences ? 'granolaNoticeDismissedAt' AS dismissed FROM users WHERE id = $1", [userId]);
  return result.rows[0]?.dismissed === true;
}

export async function dismissGranolaNotice(pool: Pool, userId: string, now: Date = new Date()): Promise<void> {
  await pool.query("UPDATE users SET preferences = preferences || jsonb_build_object('granolaNoticeDismissedAt', $2::text) WHERE id = $1", [
    userId,
    now.toISOString(),
  ]);
}

export async function granolaTemplateIds(pool: Pool, userId: string): Promise<string[]> {
  const result = await pool.query<{ ids: unknown }>("SELECT preferences -> 'granolaTemplateIds' AS ids FROM users WHERE id = $1", [userId]);
  const ids = result.rows[0]?.ids;
  return Array.isArray(ids) ? ids.filter((id): id is string => typeof id === "string") : [];
}

export async function rememberGranolaTemplates(pool: Pool, userId: string, ids: string[]): Promise<void> {
  if (ids.length === 0) return;
  const known = await granolaTemplateIds(pool, userId);
  await pool.query("UPDATE users SET preferences = preferences || jsonb_build_object('granolaTemplateIds', $2::jsonb) WHERE id = $1", [
    userId,
    JSON.stringify([...new Set([...known, ...ids])]),
  ]);
}
