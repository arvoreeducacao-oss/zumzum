import {
  cipherForWrappedKey,
  contentEncryptionOn,
  createContentKey,
  notesVisibleFields,
  PLAIN_CONTENT,
  type ContentCipher,
} from "../../scripts/lib/content-crypto.mjs";
import type { Db } from "./db";
import type { GeneratedNotes } from "./notes/schema";

export { PLAIN_CONTENT, type ContentCipher };

export type MeetingKeyRow = { id: string; content_key: string | null };

const UNWRAP_CONCURRENCY = 16;

export async function newMeetingContent(meetingId: string): Promise<{ wrapped: string | null; cipher: ContentCipher }> {
  if (!contentEncryptionOn()) return { wrapped: null, cipher: PLAIN_CONTENT };
  return createContentKey({ meetingId });
}

export function cipherOfMeeting(meetingId: string, wrapped: string | null | undefined): Promise<ContentCipher> {
  return wrapped ? cipherForWrappedKey(wrapped, { meetingId }) : Promise.resolve(PLAIN_CONTENT);
}

export async function meetingCipher(db: Db, meetingId: string): Promise<ContentCipher> {
  const result = await db.query<{ content_key: string | null }>("SELECT content_key FROM meetings WHERE id = $1", [meetingId]);
  return cipherOfMeeting(meetingId, result.rows[0]?.content_key);
}

export async function ciphersOfMeetings(rows: MeetingKeyRow[]): Promise<Map<string, ContentCipher>> {
  const ciphers = new Map<string, ContentCipher>();
  const queue: MeetingKeyRow[] = [];
  for (const row of rows) {
    if (ciphers.has(row.id) || queue.some((queued) => queued.id === row.id)) continue;
    if (!row.content_key) ciphers.set(row.id, PLAIN_CONTENT);
    else queue.push(row);
  }
  const worker = async () => {
    for (let row = queue.shift(); row; row = queue.shift()) ciphers.set(row.id, await cipherOfMeeting(row.id, row.content_key));
  };
  await Promise.all(Array.from({ length: Math.min(UNWRAP_CONCURRENCY, queue.length) }, worker));
  return ciphers;
}

export async function meetingCiphers(db: Db, meetingIds: string[]): Promise<Map<string, ContentCipher>> {
  const ids = [...new Set(meetingIds)];
  if (ids.length === 0) return new Map();
  const result = await db.query<MeetingKeyRow>("SELECT id, content_key FROM meetings WHERE id = ANY($1::text[])", [ids]);
  return ciphersOfMeetings(result.rows);
}

export function readerOf(ciphers: Map<string, ContentCipher>, meetingId: string): ContentCipher {
  return ciphers.get(meetingId) ?? PLAIN_CONTENT;
}

export async function userCipher(db: Db, userId: string): Promise<ContentCipher> {
  const result = await db.query<{ content_key: string | null }>("SELECT content_key FROM users WHERE id = $1", [userId]);
  const wrapped = result.rows[0]?.content_key;
  return wrapped ? cipherForWrappedKey(wrapped, { userId }) : PLAIN_CONTENT;
}

export async function userCipherForWrite(db: Db, userId: string): Promise<ContentCipher> {
  const current = await userCipher(db, userId);
  if (current.sealed || !contentEncryptionOn()) return current;
  const fresh = await createContentKey({ userId });
  const saved = await db.query("UPDATE users SET content_key = $2 WHERE id = $1 AND content_key IS NULL RETURNING id", [userId, fresh.wrapped]);
  return saved.rows.length > 0 ? fresh.cipher : userCipher(db, userId);
}

export function openStoredBytes(cipher: ContentCipher, bytes: Uint8Array, label: string): Uint8Array | null {
  try {
    return cipher.openBytes(bytes);
  } catch (error) {
    console.error(`[aveia] could not open the stored bytes of ${label}`, error);
    return null;
  }
}

export function sealGeneratedNotes(cipher: ContentCipher, generated: GeneratedNotes): string {
  return JSON.stringify(cipher.sealJson(generated, notesVisibleFields(generated)));
}

export function openGeneratedNotes(cipher: ContentCipher, stored: unknown): GeneratedNotes | null {
  return cipher.openJson<GeneratedNotes>(stored);
}
