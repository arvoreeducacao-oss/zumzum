import { createPublicKey, verify } from "node:crypto";
import type { Pool } from "pg";
import { withTransaction, type Db } from "./db";
import { badRequest, HttpError, notFound } from "./errors";
import { normalizeEmail } from "./identity";

type Env = Record<string, string | undefined>;

export const PUBLIC_IDENTITY_BYTES = 64;
export const SIGNATURE_BYTES = 64;
export const RECOVERY_SLOTS = 10;
export const MAX_LOOKUP_EMAILS = 50;
const SIGNING_KEY_OFFSET = 32;
const MIN_WRAP_BYTES = 133;
const MAX_WRAP_BYTES = 512;
const SIGNATURE_LABEL = Buffer.from("zumzum/signature/v1", "utf8");
const ACCOUNT_PURPOSE = "account";
const KEY_CHANGE_PURPOSE = "key-change";
const ED25519_SPKI_PREFIX = Buffer.from("302a300506032b6570032100", "hex");
const BASE64URL = /^[A-Za-z0-9_-]*$/;

export type RecoveryWrapInput = { slot: number; wrap: Buffer };

export type KeyRegistration = {
  publicIdentity: Buffer;
  accountSignature: Buffer;
  endorsement: Buffer | null;
  reset: boolean;
  recoveryWraps: RecoveryWrapInput[];
};

export type StoredKey = {
  version: number;
  publicIdentity: string;
  accountSignature: string;
  endorsement: string | null;
  createdAt: string;
  recoverySlots: number[];
};

export type PersonKey = {
  email: string;
  version: number;
  publicIdentity: string;
  accountSignature: string;
  endorsement: string | null;
};

type KeyRow = {
  version: number;
  public_identity: Buffer;
  account_signature: Buffer;
  endorsement: Buffer | null;
  created_at: Date;
};

export function endToEndOn(env: Env = process.env): boolean {
  return env.AVEIA_E2E?.trim().toLowerCase() === "on";
}

function endToEndEmails(env: Env): Set<string> {
  return new Set(
    (env.AVEIA_E2E_EMAILS ?? "")
      .split(",")
      .map((email) => normalizeEmail(email))
      .filter((email): email is string => email !== null),
  );
}

export function listedForEndToEnd(user: { email: string }, env: Env = process.env): boolean {
  const email = normalizeEmail(user.email);
  return email !== null && endToEndEmails(env).has(email);
}

export function endToEndFor(user: { email: string }, env: Env = process.env): boolean {
  return endToEndOn(env) || listedForEndToEnd(user, env);
}

export function requireEndToEnd(user: { email: string }, env: Env = process.env): void {
  if (!endToEndFor(user, env)) throw notFound();
}

function lengthPrefixed(part: Buffer): Buffer {
  const size = Buffer.alloc(4);
  size.writeUInt32BE(part.length);
  return Buffer.concat([size, part]);
}

export function signedMessage(purpose: string, message: Buffer): Buffer {
  return Buffer.concat([SIGNATURE_LABEL, lengthPrefixed(Buffer.from(purpose, "utf8")), lengthPrefixed(message)]);
}

export function accountStatement(publicIdentity: Buffer, email: string): Buffer {
  return Buffer.concat([publicIdentity, Buffer.from(email.trim().toLowerCase(), "utf8")]);
}

export function keyChangeStatement(publicIdentity: Buffer, version: number): Buffer {
  const versionBytes = Buffer.alloc(4);
  versionBytes.writeUInt32BE(version);
  return Buffer.concat([publicIdentity, versionBytes]);
}

function verifySignature(publicIdentity: Buffer, purpose: string, message: Buffer, signature: Buffer): boolean {
  if (publicIdentity.length !== PUBLIC_IDENTITY_BYTES || signature.length !== SIGNATURE_BYTES) return false;
  try {
    const key = createPublicKey({ key: Buffer.concat([ED25519_SPKI_PREFIX, publicIdentity.subarray(SIGNING_KEY_OFFSET)]), format: "der", type: "spki" });
    return verify(null, signedMessage(purpose, message), key, signature);
  } catch {
    return false;
  }
}

export function verifyIdentitySignature(publicIdentity: Buffer, purpose: string, message: Buffer, signature: Buffer): boolean {
  return verifySignature(publicIdentity, purpose, message, signature);
}

export function verifyAccountSignature(publicIdentity: Buffer, email: string, signature: Buffer): boolean {
  return verifySignature(publicIdentity, ACCOUNT_PURPOSE, accountStatement(publicIdentity, email), signature);
}

export function verifyKeyChange(previousIdentity: Buffer, nextIdentity: Buffer, nextVersion: number, endorsement: Buffer): boolean {
  return verifySignature(previousIdentity, KEY_CHANGE_PURPOSE, keyChangeStatement(nextIdentity, nextVersion), endorsement);
}

export function encodeBytes(bytes: Buffer): string {
  return bytes.toString("base64url");
}

function decodeField(value: unknown, field: string, sizes: { min: number; max: number }): Buffer {
  if (typeof value !== "string" || !BASE64URL.test(value)) throw badRequest(`O campo ${field} não veio no formato esperado.`, "invalid-key");
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length < sizes.min || bytes.length > sizes.max) throw badRequest(`O campo ${field} não tem o tamanho esperado.`, "invalid-key");
  return bytes;
}

function exactly(size: number): { min: number; max: number } {
  return { min: size, max: size };
}

export function parseRecoveryWraps(value: unknown): RecoveryWrapInput[] {
  if (!Array.isArray(value) || value.length !== RECOVERY_SLOTS) throw badRequest(`Mande os ${RECOVERY_SLOTS} códigos de recuperação.`, "invalid-recovery");
  const wraps = value.map((entry) => {
    const slot = (entry as { slot?: unknown })?.slot;
    if (typeof slot !== "number" || !Number.isInteger(slot) || slot < 0 || slot >= RECOVERY_SLOTS) {
      throw badRequest("Um código de recuperação veio com a posição errada.", "invalid-recovery");
    }
    return { slot, wrap: decodeField((entry as { wrap?: unknown }).wrap, "wrap", { min: MIN_WRAP_BYTES, max: MAX_WRAP_BYTES }) };
  });
  if (new Set(wraps.map((entry) => entry.slot)).size !== RECOVERY_SLOTS) throw badRequest("Os códigos de recuperação vieram repetidos.", "invalid-recovery");
  return wraps;
}

export function parseKeyRegistration(body: unknown): KeyRegistration {
  const input = (body ?? {}) as Record<string, unknown>;
  return {
    publicIdentity: decodeField(input.publicIdentity, "publicIdentity", exactly(PUBLIC_IDENTITY_BYTES)),
    accountSignature: decodeField(input.accountSignature, "accountSignature", exactly(SIGNATURE_BYTES)),
    endorsement: input.endorsement === undefined || input.endorsement === null ? null : decodeField(input.endorsement, "endorsement", exactly(SIGNATURE_BYTES)),
    reset: input.reset === true,
    recoveryWraps: parseRecoveryWraps(input.recoveryWraps),
  };
}

export async function currentPublicIdentity(db: Db, userId: string): Promise<Buffer | null> {
  return (await currentKeyRow(db, userId))?.public_identity ?? null;
}

async function currentKeyRow(db: Db, userId: string, lock = false): Promise<KeyRow | null> {
  const result = await db.query<KeyRow>(
    `SELECT version, public_identity, account_signature, endorsement, created_at
       FROM user_keys WHERE user_id = $1 ORDER BY version DESC LIMIT 1${lock ? " FOR UPDATE" : ""}`,
    [userId],
  );
  return result.rows[0] ?? null;
}

async function recoverySlots(db: Db, userId: string, version: number): Promise<number[]> {
  const result = await db.query<{ slot: number }>("SELECT slot FROM user_recovery_wraps WHERE user_id = $1 AND key_version = $2 ORDER BY slot", [userId, version]);
  return result.rows.map((row) => Number(row.slot));
}

function storedKey(row: KeyRow, slots: number[]): StoredKey {
  return {
    version: Number(row.version),
    publicIdentity: encodeBytes(row.public_identity),
    accountSignature: encodeBytes(row.account_signature),
    endorsement: row.endorsement ? encodeBytes(row.endorsement) : null,
    createdAt: row.created_at.toISOString(),
    recoverySlots: slots,
  };
}

export async function loadOwnKey(db: Db, userId: string): Promise<StoredKey | null> {
  const row = await currentKeyRow(db, userId);
  return row ? storedKey(row, await recoverySlots(db, userId, Number(row.version))) : null;
}

async function insertWraps(db: Db, userId: string, version: number, wraps: RecoveryWrapInput[]): Promise<void> {
  for (const entry of wraps) {
    await db.query("INSERT INTO user_recovery_wraps (user_id, key_version, slot, wrap) VALUES ($1, $2, $3, $4)", [userId, version, entry.slot, entry.wrap]);
  }
}

export async function registerKey(pool: Pool, user: { id: string; email: string }, registration: KeyRegistration): Promise<StoredKey> {
  if (!verifyAccountSignature(registration.publicIdentity, user.email, registration.accountSignature)) {
    throw badRequest("A chave não está assinada para esta conta.", "invalid-signature");
  }
  return withTransaction(pool, async (db) => {
    await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`user-keys:${user.id}`]);
    const current = await currentKeyRow(db, user.id, true);
    if (current && current.public_identity.equals(registration.publicIdentity)) {
      return storedKey(current, await recoverySlots(db, user.id, Number(current.version)));
    }
    const version = current ? Number(current.version) + 1 : 1;
    const endorsed = current !== null && registration.endorsement !== null && verifyKeyChange(current.public_identity, registration.publicIdentity, version, registration.endorsement);
    if (current && !endorsed && !registration.reset) {
      throw new HttpError(409, "key-exists", "Esta conta já tem uma chave. Use um código de recuperação ou o outro computador.");
    }
    const inserted = await db.query<KeyRow>(
      `INSERT INTO user_keys (user_id, version, public_identity, account_signature, endorsement)
       VALUES ($1, $2, $3, $4, $5)
       RETURNING version, public_identity, account_signature, endorsement, created_at`,
      [user.id, version, registration.publicIdentity, registration.accountSignature, endorsed ? registration.endorsement : null],
    );
    await insertWraps(db, user.id, version, registration.recoveryWraps);
    return storedKey(inserted.rows[0]!, registration.recoveryWraps.map((entry) => entry.slot).sort((left, right) => left - right));
  });
}

export async function listRecoveryWraps(db: Db, userId: string): Promise<{ version: number; wraps: { slot: number; wrap: string }[] } | null> {
  const current = await currentKeyRow(db, userId);
  if (!current) return null;
  const version = Number(current.version);
  const result = await db.query<{ slot: number; wrap: Buffer }>("SELECT slot, wrap FROM user_recovery_wraps WHERE user_id = $1 AND key_version = $2 ORDER BY slot", [userId, version]);
  return { version, wraps: result.rows.map((row) => ({ slot: Number(row.slot), wrap: encodeBytes(row.wrap) })) };
}

export async function replaceRecoveryWraps(pool: Pool, userId: string, version: number, wraps: RecoveryWrapInput[]): Promise<number[]> {
  return withTransaction(pool, async (db) => {
    const current = await currentKeyRow(db, userId, true);
    if (!current) throw notFound("Esta conta ainda não tem chave.");
    if (Number(current.version) !== version) throw new HttpError(409, "stale-key", "A chave desta conta mudou. Abra o app de novo.");
    await db.query("DELETE FROM user_recovery_wraps WHERE user_id = $1 AND key_version = $2", [userId, version]);
    await insertWraps(db, userId, version, wraps);
    return wraps.map((entry) => entry.slot).sort((left, right) => left - right);
  });
}

export const WRAP_DIGEST_BYTES = 32;

export function parseWrapDigest(value: string | null): Buffer | null {
  if (!value || !BASE64URL.test(value)) return null;
  const digest = Buffer.from(value, "base64url");
  return digest.length === WRAP_DIGEST_BYTES ? digest : null;
}

export async function burnRecoveryWrap(db: Db, userId: string, slot: number, wrapDigest: Buffer): Promise<boolean> {
  if (!Number.isInteger(slot) || slot < 0 || slot >= RECOVERY_SLOTS || wrapDigest.length !== WRAP_DIGEST_BYTES) return false;
  const result = await db.query(
    `DELETE FROM user_recovery_wraps
      WHERE user_id = $1 AND slot = $2 AND sha256(wrap) = $3
        AND key_version = (SELECT max(version) FROM user_keys WHERE user_id = $1)`,
    [userId, slot, wrapDigest],
  );
  return (result.rowCount ?? 0) > 0;
}

export function parseLookupEmails(values: string[]): string[] {
  const emails = [...new Set(values.map((value) => normalizeEmail(value)).filter((email): email is string => email !== null))];
  if (emails.length === 0) throw badRequest("Informe ao menos um e-mail.", "missing-email");
  if (emails.length > MAX_LOOKUP_EMAILS) throw badRequest(`Peça até ${MAX_LOOKUP_EMAILS} pessoas por vez.`, "too-many-emails");
  return emails;
}

export async function publicKeysFor(db: Db, emails: string[]): Promise<PersonKey[]> {
  const result = await db.query<KeyRow & { email: string }>(
    `SELECT DISTINCT ON (k.user_id) u.email, k.version, k.public_identity, k.account_signature, k.endorsement, k.created_at
       FROM user_keys k
       JOIN users u ON u.id = k.user_id
      WHERE u.email = ANY($1::text[])
      ORDER BY k.user_id, k.version DESC`,
    [emails],
  );
  return result.rows
    .map((row) => ({
      email: row.email,
      version: Number(row.version),
      publicIdentity: encodeBytes(row.public_identity),
      accountSignature: encodeBytes(row.account_signature),
      endorsement: row.endorsement ? encodeBytes(row.endorsement) : null,
    }))
    .sort((left, right) => left.email.localeCompare(right.email));
}
