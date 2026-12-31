import type { Pool } from "pg";
import { withTransaction, type Db } from "./db";
import { encodeBytes } from "./e2e-keys";
import { badRequest, forbidden, HttpError, notFound } from "./errors";

export const LINK_TTL_SECONDS = 600;
export const MAX_FAILED_ATTEMPTS = 3;
export const MAX_RECENT_REQUESTS = 5;
export const MAX_LABEL_LENGTH = 80;
export const DEFAULT_LABEL = "Computador novo";
const KEY_BYTES = 32;
const SEALED_BYTES = 112;
const SIGNATURE_BYTES = 64;
const BASE64URL = /^[A-Za-z0-9_-]*$/;
const OPEN = "cancelled_at IS NULL AND expires_at > now()";

export type LinkInput = { ephemeralPublic: Buffer; commitment: Buffer; label: string };
export type LinkApproval = { sealed: Buffer; signature: Buffer };

export type RequesterKind = "app" | "web";

export type LinkView = {
  id: string;
  label: string;
  mine: boolean;
  requesterKind: RequesterKind;
  ephemeralPublic: string;
  commitment: string;
  approverNonce: string | null;
  requesterNonce: string | null;
  approved: boolean;
  attemptsLeft: number;
  createdAt: string;
  expiresAt: string;
};

type LinkRow = {
  id: string;
  requester_token_id: string;
  label: string;
  ephemeral_public: Buffer;
  commitment: Buffer;
  approver_nonce: Buffer | null;
  requester_nonce: Buffer | null;
  sealed_payload: Buffer | null;
  failed_attempts: number;
  recent_requests: number;
  cancelled_at: Date | null;
  created_at: Date;
  expires_at: Date;
  requester_kind: string | null;
};

const COLUMNS = `id, requester_token_id, label, ephemeral_public, commitment, approver_nonce, requester_nonce,
  sealed_payload, failed_attempts, recent_requests, cancelled_at, created_at, expires_at,
  (SELECT t.kind FROM device_tokens t WHERE t.id = device_link_requests.requester_token_id) AS requester_kind`;

function decodeExact(value: unknown, field: string, size: number): Buffer {
  if (typeof value !== "string" || !BASE64URL.test(value)) throw badRequest(`O campo ${field} não veio no formato esperado.`, "invalid-link");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== size) throw badRequest(`O campo ${field} não tem o tamanho esperado.`, "invalid-link");
  return bytes;
}

function hiddenCharacter(character: string): boolean {
  const code = character.codePointAt(0) ?? 0;
  return code < 0x20 || (code >= 0x7f && code <= 0x9f) || (code >= 0x200b && code <= 0x200f) || (code >= 0x2028 && code <= 0x202e) || (code >= 0x2066 && code <= 0x2069);
}

export function parseLabel(value: unknown): string {
  if (value === undefined || value === null) return DEFAULT_LABEL;
  if (typeof value !== "string") throw badRequest("O nome do computador não veio no formato esperado.", "invalid-link");
  const clean = [...value].map((character) => (hiddenCharacter(character) ? " " : character)).join("").replace(/\s+/g, " ").trim();
  if (!clean) return DEFAULT_LABEL;
  return [...clean].slice(0, MAX_LABEL_LENGTH).join("").trim();
}

export function parseLinkInput(body: unknown): LinkInput {
  const input = (body ?? {}) as Record<string, unknown>;
  return {
    ephemeralPublic: decodeExact(input.ephemeralPublic, "ephemeralPublic", KEY_BYTES),
    commitment: decodeExact(input.commitment, "commitment", KEY_BYTES),
    label: parseLabel(input.label),
  };
}

export function parseNonce(body: unknown): Buffer {
  return decodeExact(((body ?? {}) as Record<string, unknown>).nonce, "nonce", KEY_BYTES);
}

export function parseApproval(body: unknown): LinkApproval {
  const input = (body ?? {}) as Record<string, unknown>;
  return { sealed: decodeExact(input.sealed, "sealed", SEALED_BYTES), signature: decodeExact(input.signature, "signature", SIGNATURE_BYTES) };
}

function viewOf(row: LinkRow, deviceId: string): LinkView {
  return {
    id: row.id,
    label: row.label,
    mine: row.requester_token_id === deviceId,
    requesterKind: row.requester_kind === "web" ? "web" : "app",
    ephemeralPublic: encodeBytes(row.ephemeral_public),
    commitment: encodeBytes(row.commitment),
    approverNonce: row.approver_nonce ? encodeBytes(row.approver_nonce) : null,
    requesterNonce: row.requester_nonce ? encodeBytes(row.requester_nonce) : null,
    approved: row.sealed_payload !== null,
    attemptsLeft: Math.max(0, MAX_FAILED_ATTEMPTS - Number(row.failed_attempts)),
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  };
}

async function openRow(db: Db, userId: string, id: string): Promise<LinkRow | null> {
  const result = await db.query<LinkRow>(`SELECT ${COLUMNS} FROM device_link_requests WHERE id = $1 AND user_id = $2 AND ${OPEN}`, [id, userId]);
  return result.rows[0] ?? null;
}

function gone(): HttpError {
  return notFound("Esse pedido não está mais aberto. Peça de novo no computador novo.");
}

export async function currentLink(db: Db, userId: string, deviceId: string): Promise<LinkView | null> {
  const result = await db.query<LinkRow>(`SELECT ${COLUMNS} FROM device_link_requests WHERE user_id = $1 AND ${OPEN}`, [userId]);
  const row = result.rows[0];
  return row ? viewOf(row, deviceId) : null;
}

export async function createLink(pool: Pool, userId: string, deviceId: string, input: LinkInput): Promise<LinkView> {
  return withTransaction(pool, (db) => openLink(db, userId, deviceId, input));
}

export async function lockLinks(db: Db, userId: string): Promise<void> {
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`device-link:${userId}`]);
}

export async function openLink(db: Db, userId: string, deviceId: string, input: LinkInput): Promise<LinkView> {
  await lockLinks(db, userId);
  const key = await db.query("SELECT 1 FROM user_keys WHERE user_id = $1 LIMIT 1", [userId]);
  if (key.rows.length === 0) throw new HttpError(409, "no-key", "Esta conta ainda não tem chave.");
  await db.query("DELETE FROM device_link_requests WHERE user_id = $1 AND expires_at <= now()", [userId]);
  const existing = (await db.query<LinkRow>(`SELECT ${COLUMNS} FROM device_link_requests WHERE user_id = $1 FOR UPDATE`, [userId])).rows[0];
  if (existing && existing.cancelled_at === null && existing.requester_token_id !== deviceId) {
    throw new HttpError(409, "link-open", "Outro computador já pediu para entrar. Espere o pedido dele terminar.");
  }
  const recent = existing ? Number(existing.recent_requests) + 1 : 1;
  if (recent > MAX_RECENT_REQUESTS) {
    throw new HttpError(429, "too-many-links", "Você pediu muitas vezes seguidas. Espere 10 minutos e peça de novo.");
  }
  await db.query("DELETE FROM device_link_requests WHERE user_id = $1", [userId]);
  const inserted = await db.query<LinkRow>(
    `INSERT INTO device_link_requests (user_id, requester_token_id, label, ephemeral_public, commitment, recent_requests, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6, now() + make_interval(secs => $7))
     RETURNING ${COLUMNS}`,
    [userId, deviceId, input.label, input.ephemeralPublic, input.commitment, recent, LINK_TTL_SECONDS],
  );
  return viewOf(inserted.rows[0]!, deviceId);
}

export async function answerLink(db: Db, userId: string, deviceId: string, id: string, nonce: Buffer): Promise<LinkView> {
  const updated = await db.query<LinkRow>(
    `UPDATE device_link_requests SET approver_nonce = $4
      WHERE id = $1 AND user_id = $2 AND requester_token_id <> $3 AND approver_nonce IS NULL AND ${OPEN}
      RETURNING ${COLUMNS}`,
    [id, userId, deviceId, nonce],
  );
  if (updated.rows[0]) return viewOf(updated.rows[0], deviceId);
  const row = await openRow(db, userId, id);
  if (!row) throw gone();
  if (row.requester_token_id === deviceId) throw forbidden("O computador que pediu não pode aprovar o próprio pedido.");
  if (row.approver_nonce && row.approver_nonce.equals(nonce)) return viewOf(row, deviceId);
  throw new HttpError(409, "link-answered", "Outro computador já respondeu a esse pedido.");
}

export async function revealLink(db: Db, userId: string, deviceId: string, id: string, nonce: Buffer): Promise<LinkView> {
  const updated = await db.query<LinkRow>(
    `UPDATE device_link_requests SET requester_nonce = $4
      WHERE id = $1 AND user_id = $2 AND requester_token_id = $3 AND approver_nonce IS NOT NULL AND requester_nonce IS NULL AND ${OPEN}
      RETURNING ${COLUMNS}`,
    [id, userId, deviceId, nonce],
  );
  if (updated.rows[0]) return viewOf(updated.rows[0], deviceId);
  const row = await openRow(db, userId, id);
  if (!row) throw gone();
  if (row.requester_token_id !== deviceId) throw forbidden("Só o computador que pediu pode mostrar o código.");
  if (!row.approver_nonce) throw new HttpError(409, "link-waiting", "O outro computador ainda não recebeu o pedido.");
  if (row.requester_nonce && row.requester_nonce.equals(nonce)) return viewOf(row, deviceId);
  throw new HttpError(409, "link-revealed", "Esse pedido já mostrou o código.");
}

export async function missLink(db: Db, userId: string, deviceId: string, id: string): Promise<{ attemptsLeft: number; cancelled: boolean }> {
  const updated = await db.query<{ failed_attempts: number; cancelled_at: Date | null }>(
    `UPDATE device_link_requests
        SET failed_attempts = failed_attempts + 1,
            cancelled_at = CASE WHEN failed_attempts + 1 >= $4 THEN now() ELSE NULL END
      WHERE id = $1 AND user_id = $2 AND requester_token_id <> $3 AND sealed_payload IS NULL AND failed_attempts < $4 AND ${OPEN}
      RETURNING failed_attempts, cancelled_at`,
    [id, userId, deviceId, MAX_FAILED_ATTEMPTS],
  );
  const row = updated.rows[0];
  if (!row) throw gone();
  return { attemptsLeft: Math.max(0, MAX_FAILED_ATTEMPTS - Number(row.failed_attempts)), cancelled: row.cancelled_at !== null };
}

export async function approveLink(db: Db, userId: string, deviceId: string, id: string, approval: LinkApproval): Promise<void> {
  const updated = await db.query(
    `UPDATE device_link_requests SET sealed_payload = $4, signature = $5
      WHERE id = $1 AND user_id = $2 AND requester_token_id <> $3
        AND approver_nonce IS NOT NULL AND requester_nonce IS NOT NULL AND sealed_payload IS NULL AND ${OPEN}`,
    [id, userId, deviceId, approval.sealed, approval.signature],
  );
  if ((updated.rowCount ?? 0) > 0) return;
  const row = await openRow(db, userId, id);
  if (!row) throw gone();
  if (row.requester_token_id === deviceId) throw forbidden("O computador que pediu não pode aprovar o próprio pedido.");
  if (row.sealed_payload) throw new HttpError(409, "link-approved", "Esse pedido já foi aprovado.");
  throw new HttpError(409, "link-waiting", "O computador novo ainda não mostrou o código.");
}

export async function cancelLink(db: Db, userId: string, id: string): Promise<void> {
  const updated = await db.query(
    `UPDATE device_link_requests SET cancelled_at = now(), sealed_payload = NULL, signature = NULL
      WHERE id = $1 AND user_id = $2 AND ${OPEN}`,
    [id, userId],
  );
  if ((updated.rowCount ?? 0) === 0) throw gone();
}

export async function claimLink(db: Db, userId: string, deviceId: string, id: string): Promise<{ sealed: string; signature: string }> {
  const deleted = await db.query<{ sealed_payload: Buffer; signature: Buffer }>(
    `DELETE FROM device_link_requests
      WHERE id = $1 AND user_id = $2 AND requester_token_id = $3 AND sealed_payload IS NOT NULL AND ${OPEN}
      RETURNING sealed_payload, signature`,
    [id, userId, deviceId],
  );
  const row = deleted.rows[0];
  if (row) return { sealed: encodeBytes(row.sealed_payload), signature: encodeBytes(row.signature) };
  const open = await openRow(db, userId, id);
  if (!open) throw gone();
  if (open.requester_token_id !== deviceId) throw forbidden("Só o computador que pediu pode receber a chave.");
  throw new HttpError(409, "link-waiting", "O outro computador ainda não aprovou.");
}

export async function deleteExpiredLinks(db: Db): Promise<number> {
  const result = await db.query("DELETE FROM device_link_requests WHERE expires_at <= now()");
  return result.rowCount ?? 0;
}
