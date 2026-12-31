import type { Db } from "./db";
import {
  deriveNameFromEmail,
  extractBearerToken,
  generateDeviceToken,
  hashDeviceToken,
  isAllowedEmail,
  type ProxyIdentity,
} from "./identity";

export type User = {
  id: string;
  email: string;
  name: string;
  defaultFolderId: string | null;
  avatarUrl: string | null;
};

type UserRow = { id: string; email: string; name: string; default_folder_id: string | null; avatar_url: string | null };

function toUser(row: UserRow): User {
  return { id: row.id, email: row.email, name: row.name, defaultFolderId: row.default_folder_id, avatarUrl: row.avatar_url };
}

export async function ensureUser(db: Db, identity: ProxyIdentity): Promise<User> {
  const name = identity.preferredName ?? deriveNameFromEmail(identity.email);
  const result = await db.query<UserRow>(
    `INSERT INTO users (email, name, last_seen_at)
     VALUES ($1, $2, now())
     ON CONFLICT (email) DO UPDATE SET last_seen_at = now()
     RETURNING id, email, name, default_folder_id, avatar_url`,
    [identity.email, name],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Não consegui criar o usuário.");
  return toUser(row);
}

export async function findUserByEmail(db: Db, email: string): Promise<User | null> {
  const result = await db.query<UserRow>(
    "SELECT id, email, name, default_folder_id, avatar_url FROM users WHERE email = $1",
    [email],
  );
  const row = result.rows[0];
  return row ? toUser(row) : null;
}

export async function findUserById(db: Db, id: string): Promise<User | null> {
  const result = await db.query<UserRow>("SELECT id, email, name, default_folder_id, avatar_url FROM users WHERE id = $1", [id]);
  const row = result.rows[0];
  return row ? toUser(row) : null;
}

export type DeviceTokenKind = "extension" | "mcp" | "app" | "web";

export async function resolveDevice(
  db: Db,
  headers: Headers,
  domains: string[],
  kind: DeviceTokenKind = "extension",
): Promise<{ user: User; tokenId: string } | null> {
  const token = extractBearerToken(headers);
  if (!token) return null;
  const result = await db.query<UserRow & { token_id: string }>(
    `SELECT u.id, u.email, u.name, u.default_folder_id, u.avatar_url, t.id AS token_id
     FROM device_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.token_hash = $1 AND t.kind = $2 AND t.revoked_at IS NULL`,
    [hashDeviceToken(token), kind],
  );
  const row = result.rows[0];
  if (!row) return null;
  if (!isAllowedEmail(row.email, domains)) return null;
  await db.query(
    `UPDATE device_tokens SET last_used_at = now()
     WHERE id = $1 AND (last_used_at IS NULL OR last_used_at < now() - interval '30 seconds')`,
    [row.token_id],
  );
  return { user: toUser(row), tokenId: row.token_id };
}

export async function isRevokedDevice(db: Db, headers: Headers, kind: DeviceTokenKind): Promise<boolean> {
  const token = extractBearerToken(headers);
  if (!token) return false;
  const result = await db.query(
    `SELECT 1 FROM device_tokens WHERE token_hash = $1 AND kind = $2 AND revoked_at IS NOT NULL LIMIT 1`,
    [hashDeviceToken(token), kind],
  );
  return result.rows.length > 0;
}

export async function resolveDeviceUser(
  db: Db,
  headers: Headers,
  domains: string[],
  kind: DeviceTokenKind = "extension",
): Promise<User | null> {
  const device = await resolveDevice(db, headers, domains, kind);
  return device ? device.user : null;
}

export async function findAppSessionUser(db: Db, tokenId: string, domains: string[]): Promise<User | null> {
  const result = await db.query<UserRow>(
    `SELECT u.id, u.email, u.name, u.default_folder_id, u.avatar_url
     FROM device_tokens t
     JOIN users u ON u.id = t.user_id
     WHERE t.id = $1 AND t.kind = 'app' AND t.revoked_at IS NULL`,
    [tokenId],
  );
  const row = result.rows[0];
  if (!row || !isAllowedEmail(row.email, domains)) return null;
  return toUser(row);
}

export type DeviceSummary = {
  id: string;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  oauthClient: string | null;
};

export async function createDeviceToken(
  db: Db,
  userId: string,
  label: string,
  kind: DeviceTokenKind = "extension",
  oauthClient: string | null = null,
): Promise<{ token: string; device: DeviceSummary }> {
  const token = generateDeviceToken(kind);
  const result = await db.query<{ id: string; label: string; created_at: Date }>(
    `INSERT INTO device_tokens (user_id, token_hash, label, kind, oauth_client)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, label, created_at`,
    [userId, hashDeviceToken(token), label.slice(0, 120), kind, oauthClient],
  );
  const row = result.rows[0];
  if (!row) throw new Error("Não consegui criar o dispositivo.");
  return {
    token,
    device: { id: row.id, label: row.label, createdAt: row.created_at.toISOString(), lastUsedAt: null, oauthClient },
  };
}

export async function listDevices(
  db: Db,
  userId: string,
  kind: DeviceTokenKind = "extension",
): Promise<DeviceSummary[]> {
  const result = await db.query<{
    id: string;
    label: string;
    created_at: Date;
    last_used_at: Date | null;
    oauth_client: string | null;
  }>(
    `SELECT id, label, created_at, last_used_at, oauth_client FROM device_tokens
     WHERE user_id = $1 AND kind = $2 AND revoked_at IS NULL
     ORDER BY created_at DESC`,
    [userId, kind],
  );
  return result.rows.map((row) => ({
    id: row.id,
    label: row.label,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
    oauthClient: row.oauth_client,
  }));
}

export async function revokeDevice(
  db: Db,
  userId: string,
  deviceId: string,
  kind: DeviceTokenKind = "extension",
): Promise<boolean> {
  const result = await db.query(
    `UPDATE device_tokens SET revoked_at = now()
     WHERE id = $1 AND user_id = $2 AND kind = $3 AND revoked_at IS NULL`,
    [deviceId, userId, kind],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function hasActiveDevice(db: Db, userId: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM device_tokens
     WHERE user_id = $1 AND kind = 'extension' AND revoked_at IS NULL AND last_used_at IS NOT NULL LIMIT 1`,
    [userId],
  );
  return result.rows.length > 0;
}

export async function setDefaultFolder(
  db: Db,
  userId: string,
  folderId: string | null,
): Promise<void> {
  await db.query("UPDATE users SET default_folder_id = $2 WHERE id = $1", [userId, folderId]);
}

export async function setAvatar(db: Db, userId: string, avatarUrl: string | null): Promise<void> {
  await db.query("UPDATE users SET avatar_url = $2 WHERE id = $1 AND avatar_url IS DISTINCT FROM $2", [userId, avatarUrl]);
}
