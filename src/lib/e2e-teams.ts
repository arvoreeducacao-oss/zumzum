import type { Pool } from "pg";
import { withTransaction, type Db } from "./db";
import { encodeBytes } from "./e2e-keys";
import { badRequest, forbidden, HttpError, notFound } from "./errors";
import { normalizeEmail } from "./identity";

export const TEAM_PUBLIC_KEY_BYTES = 32;
export const TEAM_WRAP_BYTES = 80;
export const TEAM_SIGNATURE_BYTES = 64;
export const MAX_RELEASES_PER_CALL = 60;

const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type ReleaseInput = { email: string; userKeyVersion: number; wrap: Buffer; signature: Buffer };

export type TeamKeyCreation = {
  version: number;
  publicKey: Buffer;
  creatorKeyVersion: number;
  certificate: Buffer;
  releases: ReleaseInput[];
};

export type SignerView = { email: string; keyVersion: number; publicIdentity: string; accountSignature: string };

export type TeamKeyView = { version: number; publicKey: string; certificate: string; creator: SignerView };

export type TeamReleaseView = { version: number; userKeyVersion: number; wrap: string; signature: string; releaser: SignerView };

export type WaitingMember = { email: string; name: string; keyVersion: number; invitedBy: string | null; joinedAt: string };

export type TeamForKeys = {
  folderId: string;
  name: string;
  isPublic: boolean;
  keys: TeamKeyView[];
  myReleases: TeamReleaseView[];
  waiting: WaitingMember[];
  holders: string[];
};

function bytesField(value: unknown, size: number, code: string): Buffer {
  if (typeof value !== "string" || !BASE64URL.test(value)) throw badRequest("Um campo da chave do time veio num formato que não conheço.", code);
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== size) throw badRequest("Um campo da chave do time não tem o tamanho esperado.", code);
  return bytes;
}

function positiveInteger(value: unknown, message: string, code: string): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) throw badRequest(message, code);
  return value;
}

export function parseReleases(value: unknown): ReleaseInput[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > MAX_RELEASES_PER_CALL) throw badRequest("Envie as liberações numa lista.", "invalid-releases");
  const seen = new Set<string>();
  return value.map((item) => {
    const entry = (item ?? {}) as Record<string, unknown>;
    const email = typeof entry.email === "string" ? normalizeEmail(entry.email) : null;
    if (!email) throw badRequest("Cada liberação precisa do e-mail de quem recebe.", "invalid-releases");
    if (seen.has(email)) throw badRequest("A mesma pessoa veio duas vezes.", "invalid-releases");
    seen.add(email);
    return {
      email,
      userKeyVersion: positiveInteger(entry.userKeyVersion, "Informe a versão da chave de quem recebe.", "invalid-releases"),
      wrap: bytesField(entry.wrap, TEAM_WRAP_BYTES, "invalid-releases"),
      signature: bytesField(entry.signature, TEAM_SIGNATURE_BYTES, "invalid-releases"),
    };
  });
}

export function parseTeamKeyCreation(body: unknown): TeamKeyCreation {
  const input = (body ?? {}) as Record<string, unknown>;
  return {
    version: positiveInteger(input.version, "Informe a versão da chave do time.", "invalid-team-key"),
    publicKey: bytesField(input.publicKey, TEAM_PUBLIC_KEY_BYTES, "invalid-team-key"),
    creatorKeyVersion: positiveInteger(input.creatorKeyVersion, "Informe a versão da sua chave.", "invalid-team-key"),
    certificate: bytesField(input.certificate, TEAM_SIGNATURE_BYTES, "invalid-team-key"),
    releases: parseReleases(input.releases),
  };
}

async function lockTeam(db: Db, folderId: string): Promise<void> {
  const found = await db.query("SELECT 1 FROM folders WHERE id = $1 AND deleted_at IS NULL FOR UPDATE", [folderId]);
  if (found.rows.length === 0) throw notFound("Não encontrei esse time.");
}

async function latestKeyVersion(db: Db, userId: string): Promise<number | null> {
  const result = await db.query<{ version: number | null }>("SELECT max(version) AS version FROM user_keys WHERE user_id = $1", [userId]);
  return result.rows[0]?.version ?? null;
}

async function requireMember(db: Db, folderId: string, userId: string): Promise<void> {
  const found = await db.query("SELECT 1 FROM folder_members WHERE folder_id = $1 AND user_id = $2 AND removed_at IS NULL", [folderId, userId]);
  if (found.rows.length === 0) throw forbidden("Você não está nesse time.");
}

async function requireCurrentKey(db: Db, userId: string, version: number): Promise<void> {
  const latest = await latestKeyVersion(db, userId);
  if (latest === null) throw new HttpError(409, "no-key", "Este computador ainda não tem a chave da sua conta.");
  if (latest !== version) throw new HttpError(409, "stale-key", "A sua chave mudou. Atualize e tente de novo.");
}

type Recipient = { id: string; email: string; latest: number | null; member: boolean };

async function saveReleases(db: Db, folderId: string, version: number, releaser: { id: string; keyVersion: number }, releases: ReleaseInput[]): Promise<number> {
  const emails = releases.map((release) => release.email);
  await db.query(
    `SELECT pg_advisory_xact_lock_shared(hashtext('user-keys:' || u.id::text))
       FROM (SELECT id FROM users WHERE email = ANY($1::text[]) ORDER BY id) AS u`,
    [emails],
  );
  const found = await db.query<Recipient>(
    `SELECT u.id, u.email,
            (SELECT max(k.version) FROM user_keys k WHERE k.user_id = u.id) AS latest,
            EXISTS (SELECT 1 FROM folder_members fm WHERE fm.folder_id = $1 AND fm.user_id = u.id AND fm.removed_at IS NULL) AS member
       FROM users u WHERE u.email = ANY($2::text[])`,
    [folderId, emails],
  );
  const recipients = new Map(found.rows.map((row) => [row.email, row]));
  for (const release of releases) {
    const recipient = recipients.get(release.email);
    if (!recipient?.member) throw forbidden("Só se libera a chave do time para quem está no time.");
    if (recipient.latest === null) throw new HttpError(409, "no-key", "Essa pessoa ainda não abriu o app novo.");
    if (recipient.latest !== release.userKeyVersion) throw new HttpError(409, "stale-key", "A chave dessa pessoa mudou. Atualize e tente de novo.");
  }
  await db.query(
    `INSERT INTO team_key_wraps (folder_id, team_key_version, user_id, user_key_version, wrap, released_by, releaser_key_version, signature)
     SELECT $1, $2, r.user_id, r.user_key_version, r.wrap, $3, $4, r.signature
       FROM unnest($5::uuid[], $6::int[], $7::bytea[], $8::bytea[]) AS r (user_id, user_key_version, wrap, signature)
     ON CONFLICT (folder_id, team_key_version, user_id) DO UPDATE
       SET user_key_version = EXCLUDED.user_key_version, wrap = EXCLUDED.wrap, released_by = EXCLUDED.released_by,
           releaser_key_version = EXCLUDED.releaser_key_version, signature = EXCLUDED.signature, created_at = now()`,
    [
      folderId,
      version,
      releaser.id,
      releaser.keyVersion,
      releases.map((release) => recipients.get(release.email)!.id),
      releases.map((release) => release.userKeyVersion),
      releases.map((release) => release.wrap),
      releases.map((release) => release.signature),
    ],
  );
  return releases.length;
}

export async function createTeamKey(pool: Pool, folderId: string, creator: { id: string; email: string }, creation: TeamKeyCreation): Promise<{ version: number; released: number }> {
  return withTransaction(pool, async (db) => {
    await lockTeam(db, folderId);
    await requireMember(db, folderId, creator.id);
    await requireCurrentKey(db, creator.id, creation.creatorKeyVersion);
    const current = await db.query<{ version: number | null }>("SELECT max(version) AS version FROM team_keys WHERE folder_id = $1", [folderId]);
    const expected = (current.rows[0]?.version ?? 0) + 1;
    if (creation.version !== expected) throw new HttpError(409, "team-key-exists", "Outra pessoa do time acabou de criar a chave. Atualize e tente de novo.");
    if (!creation.releases.some((release) => release.email === normalizeEmail(creator.email))) {
      throw badRequest("A chave nova do time precisa vir liberada para quem a criou.", "creator-release-required");
    }
    await db.query(
      "INSERT INTO team_keys (folder_id, version, public_key, created_by, creator_key_version, certificate) VALUES ($1, $2, $3, $4, $5, $6)",
      [folderId, creation.version, creation.publicKey, creator.id, creation.creatorKeyVersion, creation.certificate],
    );
    const released = await saveReleases(db, folderId, creation.version, { id: creator.id, keyVersion: creation.creatorKeyVersion }, creation.releases);
    return { version: creation.version, released };
  });
}

export async function releaseTeamKey(pool: Pool, folderId: string, version: number, releaser: { id: string }, releaserKeyVersion: number, releases: ReleaseInput[]): Promise<{ released: number }> {
  return withTransaction(pool, async (db) => {
    await lockTeam(db, folderId);
    await requireMember(db, folderId, releaser.id);
    await requireCurrentKey(db, releaser.id, releaserKeyVersion);
    const holds = await db.query("SELECT 1 FROM team_key_wraps WHERE folder_id = $1 AND team_key_version = $2 AND user_id = $3", [folderId, version, releaser.id]);
    if (holds.rows.length === 0) throw forbidden("Só quem já tem a chave do time consegue liberar.");
    return { released: await saveReleases(db, folderId, version, { id: releaser.id, keyVersion: releaserKeyVersion }, releases) };
  });
}

type SignerRow = { email: string; signer_version: number; public_identity: Buffer; account_signature: Buffer };

function signerOf(row: SignerRow): SignerView {
  return { email: row.email, keyVersion: row.signer_version, publicIdentity: encodeBytes(row.public_identity), accountSignature: encodeBytes(row.account_signature) };
}

export async function listTeamsForKeys(db: Db, viewer: { id: string }): Promise<TeamForKeys[]> {
  const teams = await db.query<{ id: string; name: string; is_public: boolean }>(
    `SELECT f.id, f.name, f.is_public FROM folders f
       JOIN folder_members fm ON fm.folder_id = f.id AND fm.user_id = $1 AND fm.removed_at IS NULL
      WHERE f.deleted_at IS NULL
      ORDER BY f.name`,
    [viewer.id],
  );
  if (teams.rows.length === 0) return [];
  const ids = teams.rows.map((team) => team.id);
  const [keys, mine, waiting, holders] = await Promise.all([
    db.query<{ folder_id: string; version: number; public_key: Buffer; certificate: Buffer } & SignerRow>(
      `SELECT k.folder_id, k.version, k.public_key, k.certificate,
              u.email, k.creator_key_version AS signer_version, uk.public_identity, uk.account_signature
         FROM team_keys k
         JOIN users u ON u.id = k.created_by
         JOIN user_keys uk ON uk.user_id = k.created_by AND uk.version = k.creator_key_version
        WHERE k.folder_id = ANY($1::uuid[])
        ORDER BY k.folder_id, k.version`,
      [ids],
    ),
    db.query<{ folder_id: string; team_key_version: number; user_key_version: number; wrap: Buffer; signature: Buffer } & SignerRow>(
      `SELECT w.folder_id, w.team_key_version, w.user_key_version, w.wrap, w.signature,
              u.email, w.releaser_key_version AS signer_version, uk.public_identity, uk.account_signature
         FROM team_key_wraps w
         JOIN users u ON u.id = w.released_by
         JOIN user_keys uk ON uk.user_id = w.released_by AND uk.version = w.releaser_key_version
        WHERE w.folder_id = ANY($1::uuid[]) AND w.user_id = $2
        ORDER BY w.folder_id, w.team_key_version`,
      [ids, viewer.id],
    ),
    db.query<{ folder_id: string; email: string; name: string; key_version: number; invited_by: string | null; joined_at: Date }>(
      `SELECT fm.folder_id, u.email, u.name, k.version AS key_version, inviter.name AS invited_by, fm.created_at AS joined_at
         FROM folder_members fm
         JOIN users u ON u.id = fm.user_id
         CROSS JOIN LATERAL (SELECT max(version) AS version FROM user_keys WHERE user_id = u.id) k
         LEFT JOIN users inviter ON inviter.id = fm.added_by
         JOIN LATERAL (SELECT max(version) AS version FROM team_keys WHERE folder_id = fm.folder_id) latest ON latest.version IS NOT NULL
        WHERE fm.folder_id = ANY($1::uuid[]) AND fm.removed_at IS NULL AND fm.user_id <> $2 AND k.version IS NOT NULL
          AND NOT EXISTS (
            SELECT 1 FROM team_key_wraps w
             WHERE w.folder_id = fm.folder_id AND w.team_key_version = latest.version AND w.user_id = fm.user_id AND w.user_key_version = k.version
          )
        ORDER BY fm.folder_id, fm.created_at`,
      [ids, viewer.id],
    ),
    db.query<{ folder_id: string; email: string }>(
      `SELECT fm.folder_id, u.email
         FROM folder_members fm
         JOIN users u ON u.id = fm.user_id
         CROSS JOIN LATERAL (SELECT max(version) AS version FROM user_keys WHERE user_id = u.id) k
         JOIN LATERAL (SELECT max(version) AS version FROM team_keys WHERE folder_id = fm.folder_id) latest ON latest.version IS NOT NULL
        WHERE fm.folder_id = ANY($1::uuid[]) AND fm.removed_at IS NULL AND fm.user_id <> $2
          AND EXISTS (
            SELECT 1 FROM team_key_wraps w
             WHERE w.folder_id = fm.folder_id AND w.team_key_version = latest.version AND w.user_id = fm.user_id AND w.user_key_version = k.version
          )
        ORDER BY fm.folder_id, fm.created_at`,
      [ids, viewer.id],
    ),
  ]);
  return teams.rows.map((team) => ({
    folderId: team.id,
    name: team.name,
    isPublic: team.is_public,
    keys: keys.rows
      .filter((row) => row.folder_id === team.id)
      .map((row) => ({ version: row.version, publicKey: encodeBytes(row.public_key), certificate: encodeBytes(row.certificate), creator: signerOf(row) })),
    myReleases: mine.rows
      .filter((row) => row.folder_id === team.id)
      .map((row) => ({ version: row.team_key_version, userKeyVersion: row.user_key_version, wrap: encodeBytes(row.wrap), signature: encodeBytes(row.signature), releaser: signerOf(row) })),
    waiting: waiting.rows
      .filter((row) => row.folder_id === team.id)
      .map((row) => ({ email: row.email, name: row.name, keyVersion: row.key_version, invitedBy: row.invited_by, joinedAt: row.joined_at.toISOString() })),
    holders: holders.rows.filter((row) => row.folder_id === team.id).map((row) => row.email),
  }));
}
