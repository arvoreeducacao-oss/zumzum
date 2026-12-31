import type pg from "pg";
import { sealMeeting, sealUser } from "../../scripts/lib/content-backfill.mjs";
import { contentEncryptionOn, isSealedBytes, isSealedJson } from "../../scripts/lib/content-crypto.mjs";
import { meetingCipher, meetingCiphers, readerOf, userCipher, type ContentCipher } from "@/lib/content";

function openValue(cipher: ContentCipher, value: unknown): unknown {
  if (typeof value === "string") return cipher.open(value);
  if (value instanceof Uint8Array) return isSealedBytes(value) ? Buffer.from(cipher.openBytes(value)) : value;
  if (isSealedJson(value)) return cipher.openJson(value);
  return value;
}

function openRow<Row extends object>(cipher: ContentCipher, row: Row): Row {
  return Object.fromEntries(Object.entries(row).map(([name, value]) => [name, openValue(cipher, value)])) as Row;
}

export async function openMeetingRows<Row extends object>(pool: pg.Pool, meetingId: string, rows: Row[]): Promise<Row[]> {
  const cipher = await meetingCipher(pool, meetingId);
  return rows.map((row) => openRow(cipher, row));
}

export async function openRowsByMeeting<Row extends { meeting_id: string }>(pool: pg.Pool, rows: Row[]): Promise<Row[]> {
  const ciphers = await meetingCiphers(
    pool,
    rows.map((row) => row.meeting_id),
  );
  return rows.map((row) => openRow(readerOf(ciphers, row.meeting_id), row));
}

export async function openUserRows<Row extends object>(pool: pg.Pool, userId: string, rows: Row[]): Promise<Row[]> {
  const cipher = await userCipher(pool, userId);
  return rows.map((row) => openRow(cipher, row));
}

export async function queryMeeting<Row extends pg.QueryResultRow>(pool: pg.Pool, sql: string, params: unknown[]): Promise<{ rows: Row[] }> {
  const result = await pool.query<Row>(sql, params);
  return { rows: await openMeetingRows(pool, String(params[0]), result.rows) };
}

export async function queryUser<Row extends pg.QueryResultRow>(pool: pg.Pool, sql: string, params: unknown[]): Promise<{ rows: Row[] }> {
  const result = await pool.query<Row>(sql, params);
  return { rows: await openUserRows(pool, String(params[0]), result.rows) };
}

export async function sealWrittenRows(pool: pg.Pool, owner: { meetingId: string } | { userId: string }): Promise<void> {
  if (!contentEncryptionOn()) return;
  if ("meetingId" in owner) await sealMeeting(pool, owner.meetingId);
  else await sealUser(pool, owner.userId);
}
