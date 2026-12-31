import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { BROWSER_KEY_BYTES, CONNECTOR_PURPOSE, connectorStatement } from "./connector-crypto";
import { withTransaction, type Db } from "./db";
import { currentPublicIdentity, encodeBytes, endToEndFor, verifyIdentitySignature } from "./e2e-keys";
import { badRequest, HttpError, notFound } from "./errors";
import { hashAuthorizationCode } from "./oauth/codes";
import type { AuthorizationRequest } from "./oauth/codes";
import { describeOAuthClient } from "./oauth/codes";
import { createDeviceToken } from "./users";

type Env = Record<string, string | undefined>;

export const CONNECTOR_REQUEST_SECONDS = 10 * 60;
export const CONNECTOR_CODE_SECONDS = 60;
export const UNBOUND_CONNECTOR_SECONDS = 60 * 60;
export const MAX_WAITING_REQUESTS = 3;
const SIGNATURE_BYTES = 64;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type ConnectorRequestStatus = "waiting" | "approved" | "denied" | "used" | "expired";

export type WaitingRequest = { id: string; clientName: string; host: string; browserKey: string; createdAt: string; expiresAt: string };

export type ConnectorEntry = { id: string; clientName: string; signature: string; createdAt: string; connected: boolean };

export type ConnectorApproval = { signature: Buffer };

export type RelayConnector = { id: string; clientName: string; signature: string };

export function polenOrigins(env: Env = process.env): string[] {
  const origins = (env.AVEIA_POLEN_ORIGINS ?? "")
    .split(",")
    .map((value) => value.trim())
    .filter((value) => value.length > 0);
  return origins.flatMap((value) => {
    try {
      const url = new URL(value);
      return url.protocol === "https:" ? [url.origin] : [];
    } catch {
      return [];
    }
  });
}

export function isConnectorRedirect(redirectUri: string, env: Env = process.env): boolean {
  try {
    return polenOrigins(env).includes(new URL(redirectUri).origin);
  } catch {
    return false;
  }
}

export function wantsConnector(user: { email: string }, redirectUri: string, env: Env = process.env): boolean {
  return endToEndFor(user, env) && isConnectorRedirect(redirectUri, env);
}

function exactBytes(value: unknown, size: number, field: string): Buffer {
  if (typeof value !== "string" || !BASE64URL.test(value)) throw badRequest(`O campo ${field} não veio no formato esperado.`, "invalid-connector");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== size) throw badRequest(`O campo ${field} não tem o tamanho esperado.`, "invalid-connector");
  return bytes;
}

export function parseBrowserKey(value: unknown): Buffer {
  return exactBytes(value, BROWSER_KEY_BYTES, "browserKey");
}

export function parseApproval(body: Record<string, unknown>): ConnectorApproval {
  return { signature: exactBytes(body.signature, SIGNATURE_BYTES, "signature") };
}

function hostOf(redirectUri: string): string {
  try {
    return new URL(redirectUri).host;
  } catch {
    return "";
  }
}

async function cleanUp(db: Db, now: Date): Promise<void> {
  await db.query("DELETE FROM connector_requests WHERE expires_at < $1::timestamptz - interval '1 day'", [now]);
  await db.query(`DELETE FROM connector_keys WHERE token_id IS NULL AND created_at < $1::timestamptz - make_interval(secs => $2::int)`, [now, UNBOUND_CONNECTOR_SECONDS]);
}

export async function createConnectorRequest(pool: Pool, user: { id: string }, authorization: AuthorizationRequest, browserKey: Buffer, nowMillis: number): Promise<{ id: string; expiresAt: string }> {
  const now = new Date(nowMillis);
  return withTransaction(pool, async (db) => {
    await cleanUp(db, now);
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`connector-requests:${user.id}`]);
    await db.query(
      `UPDATE connector_requests SET status = 'denied'
        WHERE id IN (SELECT id FROM connector_requests WHERE user_id = $1 AND status = 'waiting' ORDER BY created_at DESC OFFSET $2)`,
      [user.id, MAX_WAITING_REQUESTS - 1],
    );
    const inserted = await db.query<{ id: string; expires_at: Date }>(
      `INSERT INTO connector_requests (user_id, client_name, redirect_uri, code_challenge, browser_key, expires_at)
       VALUES ($1, $2, $3, $4, $5, $6) RETURNING id, expires_at`,
      [user.id, authorization.client.name.slice(0, 80) || hostOf(authorization.redirectUri), authorization.redirectUri, authorization.codeChallenge, browserKey, new Date(nowMillis + CONNECTOR_REQUEST_SECONDS * 1000)],
    );
    const row = inserted.rows[0]!;
    return { id: row.id, expiresAt: row.expires_at.toISOString() };
  });
}

type RequestRow = {
  id: string;
  user_id: string;
  client_name: string;
  redirect_uri: string;
  code_challenge: string;
  browser_key: Buffer;
  status: Exclude<ConnectorRequestStatus, "expired">;
  connector_id: string | null;
  created_at: Date;
  expires_at: Date;
};

function statusOf(row: RequestRow, now: Date): ConnectorRequestStatus {
  if (row.status === "waiting" && row.expires_at <= now) return "expired";
  if (row.status === "approved" && row.expires_at <= now) return "expired";
  return row.status;
}

export async function readConnectorRequestStatus(db: Db, userId: string, id: string, nowMillis: number): Promise<ConnectorRequestStatus> {
  const found = await db.query<RequestRow>("SELECT * FROM connector_requests WHERE id = $1 AND user_id = $2", [id, userId]);
  const row = found.rows[0];
  if (!row) throw notFound("Não encontrei esse pedido.");
  return statusOf(row, new Date(nowMillis));
}

export async function issueConnectorCode(pool: Pool, userId: string, id: string, nowMillis: number): Promise<{ code: string; redirectUri: string }> {
  const now = new Date(nowMillis);
  return withTransaction(pool, async (db) => {
    const found = await db.query<RequestRow>("SELECT * FROM connector_requests WHERE id = $1 AND user_id = $2 FOR UPDATE", [id, userId]);
    const row = found.rows[0];
    if (!row) throw notFound("Não encontrei esse pedido.");
    const status = statusOf(row, now);
    if (status !== "approved") throw new HttpError(409, `request-${status}`, "O pedido ainda não foi aprovado no app ou já venceu.");
    await db.query("DELETE FROM oauth_codes WHERE connector_request_id = $1", [id]);
    const code = randomBytes(32).toString("base64url");
    await db.query(
      `INSERT INTO oauth_codes (code_hash, user_id, client_name, redirect_uri, code_challenge, expires_at, connector_request_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [hashAuthorizationCode(code), userId, row.client_name, row.redirect_uri, row.code_challenge, new Date(nowMillis + CONNECTOR_CODE_SECONDS * 1000), id],
    );
    return { code, redirectUri: row.redirect_uri };
  });
}

export async function listWaitingRequests(db: Db, userId: string, nowMillis: number): Promise<WaitingRequest[]> {
  const found = await db.query<RequestRow>(
    "SELECT * FROM connector_requests WHERE user_id = $1 AND status = 'waiting' AND expires_at > $2 ORDER BY created_at DESC",
    [userId, new Date(nowMillis)],
  );
  return found.rows.map((row) => ({
    id: row.id,
    clientName: row.client_name,
    host: hostOf(row.redirect_uri),
    browserKey: encodeBytes(row.browser_key),
    createdAt: row.created_at.toISOString(),
    expiresAt: row.expires_at.toISOString(),
  }));
}

export async function approveConnectorRequest(pool: Pool, userId: string, id: string, approval: ConnectorApproval, nowMillis: number): Promise<{ connectorId: string }> {
  const now = new Date(nowMillis);
  return withTransaction(pool, async (db) => {
    const found = await db.query<RequestRow>("SELECT * FROM connector_requests WHERE id = $1 AND user_id = $2 FOR UPDATE", [id, userId]);
    const row = found.rows[0];
    if (!row) throw notFound("Não encontrei esse pedido.");
    if (statusOf(row, now) !== "waiting") throw new HttpError(409, "request-closed", "Esse pedido já foi respondido ou venceu.");
    const identity = await currentPublicIdentity(db, userId);
    if (!identity || !verifyIdentitySignature(identity, CONNECTOR_PURPOSE, Buffer.from(connectorStatement(row.id, row.client_name)), approval.signature)) {
      throw badRequest("A chave do conector não está assinada pela sua conta.", "invalid-signature");
    }
    await db.query("INSERT INTO connector_keys (id, user_id, client_name, signature) VALUES ($1, $2, $3, $4)", [row.id, userId, row.client_name, approval.signature]);
    await db.query("UPDATE connector_requests SET status = 'approved', connector_id = $1 WHERE id = $1", [row.id]);
    return { connectorId: row.id };
  });
}

export async function denyConnectorRequest(db: Db, userId: string, id: string): Promise<void> {
  const result = await db.query("UPDATE connector_requests SET status = 'denied' WHERE id = $1 AND user_id = $2 AND status = 'waiting'", [id, userId]);
  if ((result.rowCount ?? 0) === 0) throw notFound("Não encontrei esse pedido.");
}

export async function listConnectors(db: Db, userId: string, nowMillis: number): Promise<ConnectorEntry[]> {
  const found = await db.query<{ id: string; client_name: string; signature: Buffer; created_at: Date; token_id: string | null }>(
    `SELECT k.id, k.client_name, k.signature, k.created_at, k.token_id
       FROM connector_keys k
       LEFT JOIN device_tokens t ON t.id = k.token_id
      WHERE k.user_id = $1
        AND ((k.token_id IS NOT NULL AND t.revoked_at IS NULL) OR (k.token_id IS NULL AND k.created_at > $2::timestamptz - make_interval(secs => $3::int)))
      ORDER BY k.created_at DESC`,
    [userId, new Date(nowMillis), UNBOUND_CONNECTOR_SECONDS],
  );
  return found.rows.map((row) => ({
    id: row.id,
    clientName: row.client_name,
    signature: encodeBytes(row.signature),
    createdAt: row.created_at.toISOString(),
    connected: row.token_id !== null,
  }));
}

export async function forgetConnectorOfToken(db: Db, userId: string, tokenId: string): Promise<number> {
  const result = await db.query("DELETE FROM connector_keys WHERE token_id = $1 AND user_id = $2", [tokenId, userId]);
  return result.rowCount ?? 0;
}

export async function finishConnectorToken(db: Pool, requestId: string, redirectUri: string): Promise<string | null> {
  return withTransaction(db, async (tx) => {
    const found = await tx.query<RequestRow>(
      `SELECT r.* FROM connector_requests r JOIN connector_keys k ON k.id = r.connector_id
        WHERE r.id = $1 AND r.status = 'approved' AND k.token_id IS NULL FOR UPDATE OF r`,
      [requestId],
    );
    const row = found.rows[0];
    if (!row || !row.connector_id) return null;
    const created = await createDeviceToken(tx, row.user_id, row.client_name, "mcp", describeOAuthClient(redirectUri));
    await tx.query("UPDATE connector_keys SET token_id = $2 WHERE id = $1", [row.connector_id, created.device.id]);
    await tx.query("UPDATE connector_requests SET status = 'used' WHERE id = $1", [requestId]);
    return created.token;
  });
}

export async function connectorOfToken(db: Db, tokenId: string): Promise<RelayConnector | null> {
  const found = await db.query<{ id: string; client_name: string; signature: Buffer }>("SELECT id, client_name, signature FROM connector_keys WHERE token_id = $1", [tokenId]);
  const row = found.rows[0];
  return row ? { id: row.id, clientName: row.client_name, signature: encodeBytes(row.signature) } : null;
}
