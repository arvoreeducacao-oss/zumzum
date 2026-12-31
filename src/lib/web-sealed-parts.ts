import type { Pool } from "pg";
import { withTransaction, type Db } from "./db";
import { badRequest, forbidden, HttpError, notFound } from "./errors";
import { encodeBytes } from "./e2e-keys";
import { markAudioArrived } from "./meetings";

export const WEB_PART_KINDS = ["audio", "transcript"] as const;
export type WebPartKind = (typeof WEB_PART_KINDS)[number];
export const WEB_PART_SOURCES = ["mic", "tab", ""] as const;
export type WebPartSource = (typeof WEB_PART_SOURCES)[number];

export const MAX_WEB_PART_BYTES = 2 * 1024 * 1024;
export const MIN_WEB_PART_BYTES = 127;
export const MAX_WEB_PART_SEQ = 100_000;
export const WEB_PARTS_PAGE_BYTES = 8 * 1024 * 1024;
export const WEB_PARTS_PAGE_ROWS = 200;
export const WEB_PARTS_KEEP_MS = 30 * 24 * 60 * 60 * 1000;
export const WEB_PARTS_QUIET_MS = 90 * 1000;
export const MAX_PENDING_WEB_MEETINGS = 50;

const SEALED_PREFIX = Buffer.from("e2e:v1:", "utf8");
const WRAP_BYTES = 80;

export type WebPartAddress = { kind: WebPartKind; source: WebPartSource; seq: number };
export type WebPartCursor = WebPartAddress;
export type WebPart = WebPartAddress & { keyVersion: number; sealed: string };

function isKind(value: string): value is WebPartKind {
  return (WEB_PART_KINDS as readonly string[]).includes(value);
}

function isSource(value: string): value is WebPartSource {
  return (WEB_PART_SOURCES as readonly string[]).includes(value);
}

function parseSeq(value: string): number {
  const seq = /^\d{1,6}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(seq) || seq < 0 || seq > MAX_WEB_PART_SEQ) throw badRequest("Essa parte da gravação não existe.", "invalid-seq");
  return seq;
}

export function parseWebPartAddress(kind: string, seq: string, source: string | null): WebPartAddress {
  if (!isKind(kind)) throw badRequest("Esse tipo de parte não existe.", "invalid-kind");
  const cleanSource = source ?? "";
  if (!isSource(cleanSource)) throw badRequest("Essa origem de áudio não existe.", "invalid-source");
  return { kind, source: cleanSource, seq: parseSeq(seq) };
}

export function parseKeyVersion(value: string | null): number {
  const version = value && /^\d{1,9}$/.test(value) ? Number(value) : Number.NaN;
  if (!Number.isInteger(version) || version < 1) throw badRequest("Informe a versão da chave usada.", "invalid-key-version");
  return version;
}

export function isSealedWebPart(bytes: Uint8Array): boolean {
  if (bytes.byteLength < MIN_WEB_PART_BYTES || bytes.byteLength > MAX_WEB_PART_BYTES) return false;
  return Buffer.from(bytes.buffer, bytes.byteOffset + WRAP_BYTES, SEALED_PREFIX.length).equals(SEALED_PREFIX);
}

export function parseWebPartsCursor(value: string | null): WebPartCursor | null {
  if (!value) return null;
  const [kind = "", source = "", seq = ""] = value.split(":");
  return parseWebPartAddress(kind, seq, source);
}

export function cursorOf(part: WebPartAddress): string {
  return `${part.kind}:${part.source}:${part.seq}`;
}

type OwnedRow = { owner_id: string; state: string; ended_at: Date | null; deleted_at: Date | null };

async function lockOwnedMeeting(db: Db, meetingId: string, ownerId: string): Promise<OwnedRow> {
  const result = await db.query<OwnedRow>("SELECT owner_id, state, ended_at, deleted_at FROM meetings WHERE id = $1 FOR UPDATE", [meetingId]);
  const row = result.rows[0];
  if (!row) throw notFound("Não encontrei essa reunião.");
  if (row.owner_id !== ownerId) throw forbidden("Só quem gravou manda partes desta reunião.");
  return row;
}

async function currentKeyVersion(db: Db, userId: string): Promise<number | null> {
  const result = await db.query<{ version: number | null }>("SELECT max(version) AS version FROM user_keys WHERE user_id = $1", [userId]);
  const version = result.rows[0]?.version;
  return version === null || version === undefined ? null : Number(version);
}

export async function saveWebPart(
  pool: Pool,
  meetingId: string,
  owner: { id: string },
  part: WebPartAddress & { keyVersion: number; sealed: Uint8Array },
  now: Date = new Date(),
): Promise<void> {
  if (!isSealedWebPart(part.sealed)) throw badRequest("O servidor só guarda parte cifrada no navegador.", "not-sealed");
  await withTransaction(pool, async (db) => {
    const meeting = await lockOwnedMeeting(db, meetingId, owner.id);
    if (meeting.deleted_at) throw badRequest("Esta reunião está na lixeira.", "in-trash");
    if (meeting.state !== "recording" && meeting.ended_at && now.getTime() - meeting.ended_at.getTime() > WEB_PARTS_KEEP_MS) {
      throw badRequest("Esta gravação terminou há mais de 30 dias.", "too-late");
    }
    const built = await db.query("SELECT 1 FROM meeting_transcript_blocks WHERE meeting_id = $1 LIMIT 1", [meetingId]);
    if ((built.rowCount ?? 0) > 0) throw new HttpError(409, "built", "O app do computador já montou esta reunião.");
    const latest = await currentKeyVersion(db, owner.id);
    if (latest === null) throw new HttpError(409, "no-key", "Abra o ZumZum no computador para criar a sua chave.");
    if (latest !== part.keyVersion) throw new HttpError(409, "stale-key", "A chave da sua conta mudou. Recarregue a página e grave de novo.");
    await db.query(
      `INSERT INTO web_sealed_parts (meeting_id, kind, source, seq, key_version, sealed)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (meeting_id, kind, source, seq) DO UPDATE SET key_version = EXCLUDED.key_version, sealed = EXCLUDED.sealed, created_at = now()`,
      [meetingId, part.kind, part.source, part.seq, part.keyVersion, Buffer.from(part.sealed)],
    );
    if (part.kind === "audio") await markAudioArrived(db, meetingId);
  });
}

async function requireOwner(db: Db, meetingId: string, ownerId: string): Promise<void> {
  const result = await db.query<{ owner_id: string }>("SELECT owner_id FROM meetings WHERE id = $1", [meetingId]);
  const row = result.rows[0];
  if (!row) throw notFound("Não encontrei essa reunião.");
  if (row.owner_id !== ownerId) throw forbidden("Só quem gravou lê as partes desta reunião.");
}

export async function listWebParts(db: Db, meetingId: string, ownerId: string, after: WebPartCursor | null): Promise<{ parts: WebPart[]; next: string | null }> {
  await requireOwner(db, meetingId, ownerId);
  const sizes = await db.query<{ kind: WebPartKind; source: WebPartSource; seq: number; size: number }>(
    `SELECT kind, source, seq, octet_length(sealed) AS size
       FROM web_sealed_parts
      WHERE meeting_id = $1
        AND ($2::text IS NULL OR (kind, source, seq) > ($2::text, $3::text, $4::int))
      ORDER BY kind, source, seq
      LIMIT $5`,
    [meetingId, after?.kind ?? null, after?.source ?? "", after?.seq ?? 0, WEB_PARTS_PAGE_ROWS + 1],
  );
  const chosen: WebPartAddress[] = [];
  let bytes = 0;
  for (const row of sizes.rows) {
    const size = Number(row.size);
    if (chosen.length === WEB_PARTS_PAGE_ROWS || (chosen.length > 0 && bytes + size > WEB_PARTS_PAGE_BYTES)) break;
    bytes += size;
    chosen.push({ kind: row.kind, source: row.source, seq: Number(row.seq) });
  }
  if (chosen.length === 0) return { parts: [], next: null };
  const result = await db.query<{ kind: WebPartKind; source: WebPartSource; seq: number; key_version: number; sealed: Buffer }>(
    `SELECT p.kind, p.source, p.seq, p.key_version, p.sealed
       FROM web_sealed_parts p
       JOIN unnest($2::text[], $3::text[], $4::int[]) AS c (kind, source, seq) ON c.kind = p.kind AND c.source = p.source AND c.seq = p.seq
      WHERE p.meeting_id = $1
      ORDER BY p.kind, p.source, p.seq`,
    [meetingId, chosen.map((part) => part.kind), chosen.map((part) => part.source), chosen.map((part) => part.seq)],
  );
  const parts = result.rows.map((row) => ({ kind: row.kind, source: row.source, seq: Number(row.seq), keyVersion: Number(row.key_version), sealed: encodeBytes(row.sealed) }));
  const last = chosen.at(-1)!;
  return { parts, next: sizes.rows.length > chosen.length ? cursorOf(last) : null };
}

export async function deleteWebParts(db: Db, meetingId: string, ownerId: string): Promise<number> {
  await requireOwner(db, meetingId, ownerId);
  const result = await db.query("DELETE FROM web_sealed_parts WHERE meeting_id = $1", [meetingId]);
  return result.rowCount ?? 0;
}

export async function webRecordingPending(db: Db, meetingId: string): Promise<boolean> {
  const result = await db.query<{ pending: boolean }>(
    `SELECT EXISTS (
              SELECT 1 FROM meetings m
               WHERE m.id = $1 AND m.source = 'audio'
                 AND (EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) OR EXISTS (SELECT 1 FROM web_sealed_parts p WHERE p.meeting_id = m.id))
            ) AND NOT EXISTS (SELECT 1 FROM meeting_transcript_blocks b WHERE b.meeting_id = $1) AS pending`,
    [meetingId],
  );
  return result.rows[0]?.pending === true;
}

export async function pendingWebRecordings(db: Db, ownerId: string, meetingIds: string[]): Promise<Set<string>> {
  if (meetingIds.length === 0) return new Set();
  const result = await db.query<{ id: string }>(
    `SELECT m.id
       FROM meetings m
      WHERE m.id = ANY($1::text[]) AND m.owner_id = $2 AND m.source = 'audio' AND m.state <> 'recording'
        AND (EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) OR EXISTS (SELECT 1 FROM web_sealed_parts p WHERE p.meeting_id = m.id))
        AND NOT EXISTS (SELECT 1 FROM meeting_transcript_blocks b WHERE b.meeting_id = m.id)`,
    [meetingIds, ownerId],
  );
  return new Set(result.rows.map((row) => row.id));
}

export type PendingWebMeeting = { meetingId: string; state: string; startedAt: string; endedAt: string | null };

export async function listPendingWebMeetings(db: Db, ownerId: string, now: Date = new Date()): Promise<PendingWebMeeting[]> {
  const result = await db.query<{ id: string; state: string; started_at: Date; ended_at: Date | null }>(
    `SELECT m.id, m.state, m.started_at, m.ended_at
       FROM meetings m
       JOIN web_sealed_parts p ON p.meeting_id = m.id
      WHERE m.owner_id = $1 AND m.state <> 'recording' AND m.deleted_at IS NULL
      GROUP BY m.id, m.state, m.started_at, m.ended_at
     HAVING max(p.created_at) < $2::timestamptz - make_interval(secs => $3)
      ORDER BY m.started_at
      LIMIT $4`,
    [ownerId, now, WEB_PARTS_QUIET_MS / 1000, MAX_PENDING_WEB_MEETINGS],
  );
  return result.rows.map((row) => ({ meetingId: row.id, state: row.state, startedAt: row.started_at.toISOString(), endedAt: row.ended_at?.toISOString() ?? null }));
}

export async function deleteUnclaimedWebParts(db: Db, now: Date = new Date()): Promise<number> {
  const result = await db.query(
    `DELETE FROM web_sealed_parts p
      USING meetings m
      WHERE p.meeting_id = m.id AND m.state <> 'recording' AND m.ended_at IS NOT NULL
        AND m.ended_at < $1::timestamptz - make_interval(secs => $2)`,
    [now, WEB_PARTS_KEEP_MS / 1000],
  );
  return result.rowCount ?? 0;
}
