import { userCipher, userCipherForWrite, type ContentCipher } from "../content";
import type { Db } from "../db";
import type { DictationMode } from "./cleanup";

export type DictationRecord = { id: string; mode: DictationMode; app: string; raw: string; text: string; words: number; durationMs: number; createdAt: string };

type DictationRow = { id: string; mode: DictationMode; app: string; raw: string; text: string; words: number; duration_ms: number; created_at: Date };

const HISTORY_DAYS = 30;

function toRecord(row: DictationRow, cipher: ContentCipher): DictationRecord {
  return { id: row.id, mode: row.mode, app: row.app, raw: cipher.open(row.raw), text: cipher.open(row.text), words: row.words, durationMs: row.duration_ms, createdAt: row.created_at.toISOString() };
}

export async function saveDictation(
  db: Db,
  userId: string,
  entry: { mode: DictationMode; app: string; raw: string; text: string; words: number; durationMs: number; model: string | null },
): Promise<string> {
  const cipher = await userCipherForWrite(db, userId);
  const result = await db.query<{ id: string }>(
    `INSERT INTO dictations (user_id, mode, app, raw, text, words, duration_ms, model)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
    [userId, entry.mode, entry.app, cipher.seal(entry.raw), cipher.seal(entry.text), entry.words, entry.durationMs, entry.model],
  );
  return result.rows[0]!.id;
}

export async function listDictations(db: Db, userId: string, limit = 100): Promise<DictationRecord[]> {
  const result = await db.query<DictationRow>(
    `SELECT id, mode, app, raw, text, words, duration_ms, created_at FROM dictations
     WHERE user_id = $1 AND deleted_at IS NULL AND created_at > now() - make_interval(days => $3)
     ORDER BY created_at DESC LIMIT $2`,
    [userId, limit, HISTORY_DAYS],
  );
  if (result.rows.length === 0) return [];
  const cipher = await userCipher(db, userId);
  return result.rows.map((row) => toRecord(row, cipher));
}

export type DictationStats = { words: number; dictations: number; minutes: number };

export async function dictationStats(db: Db, userId: string): Promise<DictationStats> {
  const result = await db.query<{ words: number; dictations: number; ms: number }>(
    `SELECT COALESCE(sum(words), 0)::int AS words, count(*)::int AS dictations, COALESCE(sum(duration_ms), 0)::bigint AS ms
     FROM dictations WHERE user_id = $1 AND deleted_at IS NULL AND created_at > now() - interval '7 days'`,
    [userId],
  );
  const row = result.rows[0];
  return { words: row?.words ?? 0, dictations: row?.dictations ?? 0, minutes: Math.round(Number(row?.ms ?? 0) / 60000) };
}

export async function forgetDictation(db: Db, userId: string, id: string): Promise<boolean> {
  const result = await db.query("UPDATE dictations SET deleted_at = now() WHERE id = $1 AND user_id = $2 AND deleted_at IS NULL", [id, userId]);
  return (result.rowCount ?? 0) > 0;
}
