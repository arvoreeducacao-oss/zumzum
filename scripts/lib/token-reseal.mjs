import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto";

const VERSION = "v1";

export const SEALED_TOKEN_COLUMNS = [
  { table: "calendar_connections", key: "user_id", column: "refresh_token_sealed" },
  { table: "granola_imports", key: "user_id", column: "token_sealed" },
  { table: "user_ai_keys", key: "user_id", column: "key_sealed" },
];

export function parseTokenKey(raw) {
  if (!raw) return null;
  const key = Buffer.from(raw.trim(), "base64");
  return key.length === 32 ? key : null;
}

export function sealToken(plain, key) {
  const nonce = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  return [VERSION, nonce.toString("base64url"), cipher.getAuthTag().toString("base64url"), body.toString("base64url")].join(".");
}

export function unsealToken(sealed, key) {
  const [version, nonce, tag, body] = sealed.split(".");
  if (version !== VERSION || !nonce || !tag || !body) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, Buffer.from(nonce, "base64url"));
    decipher.setAuthTag(Buffer.from(tag, "base64url"));
    return Buffer.concat([decipher.update(Buffer.from(body, "base64url")), decipher.final()]).toString("utf8");
  } catch {
    return null;
  }
}

function emptyCounts() {
  return { total: 0, resealed: 0, alreadyCurrent: 0, unreadable: 0 };
}

async function resealColumn(client, spec, keys, apply) {
  const counts = emptyCounts();
  const lock = apply ? " FOR UPDATE" : "";
  const rows = await client.query(`SELECT ${spec.key} AS id, ${spec.column} AS sealed FROM ${spec.table} WHERE ${spec.column} IS NOT NULL${lock}`);
  for (const row of rows.rows) {
    counts.total += 1;
    if (unsealToken(row.sealed, keys.current) !== null) {
      counts.alreadyCurrent += 1;
      continue;
    }
    const plain = unsealToken(row.sealed, keys.previous);
    if (plain === null) {
      counts.unreadable += 1;
      continue;
    }
    counts.resealed += 1;
    if (apply) await client.query(`UPDATE ${spec.table} SET ${spec.column} = $1 WHERE ${spec.key} = $2`, [sealToken(plain, keys.current), row.id]);
  }
  return counts;
}

export async function resealTokens(pool, { previous, current, apply = false }) {
  if (!previous || !current) throw new Error("Both the previous and the current token key must be 32 bytes in base64.");
  if (previous.equals(current)) throw new Error("The previous and the current token key are the same.");
  const result = {};
  for (const spec of SEALED_TOKEN_COLUMNS) {
    const client = await pool.connect();
    try {
      await client.query("BEGIN");
      result[spec.table] = await resealColumn(client, spec, { previous, current }, apply);
      await client.query(apply ? "COMMIT" : "ROLLBACK");
    } catch (error) {
      await client.query("ROLLBACK");
      throw error;
    } finally {
      client.release();
    }
  }
  return result;
}
