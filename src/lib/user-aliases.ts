import type { Pool } from "pg";
import { withTransaction, type Db } from "./db";
import { badRequest } from "./errors";
import { json, readJsonBody } from "./http";
import { aliasKey, plainPersonName } from "./notes/speaker-identity";

export type AliasOrigin = "self" | "learned" | "slack";

export type UserAlias = { alias: string; origin: AliasOrigin };

export const ALIAS_LIMITS = { chars: 40, perUser: 12 } as const;

const ALIAS_MIN_CHARS = 2;
const ALIAS_SHAPE = /^[\p{L}][\p{L}\p{M}'. -]*$/u;

export function cleanAlias(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export function isUsableAlias(alias: string, ownName: string): boolean {
  if (alias.length < ALIAS_MIN_CHARS || alias.length > ALIAS_LIMITS.chars || !ALIAS_SHAPE.test(alias)) return false;
  const key = aliasKey(alias);
  return key.length >= ALIAS_MIN_CHARS && plainPersonName(alias) !== plainPersonName(ownName);
}

export async function listUserAliases(db: Db, userId: string): Promise<UserAlias[]> {
  const result = await db.query<UserAlias>("SELECT alias, origin FROM user_aliases WHERE user_id = $1 ORDER BY lower(alias)", [userId]);
  return result.rows;
}

export async function replaceOwnAliases(db: Db, user: { id: string; name: string }, raw: unknown): Promise<UserAlias[]> {
  if (!Array.isArray(raw)) throw badRequest("Mande a lista de apelidos.");
  const wanted = new Map<string, string>();
  for (const value of raw) {
    const alias = cleanAlias(value);
    if (!alias) continue;
    if (alias.length > ALIAS_LIMITS.chars) throw badRequest(`Cada apelido aceita até ${ALIAS_LIMITS.chars} caracteres.`);
    if (!isUsableAlias(alias, user.name)) throw badRequest(`"${alias}" não parece um apelido. Use só letras.`);
    if (!wanted.has(aliasKey(alias))) wanted.set(aliasKey(alias), alias);
  }
  if (wanted.size > ALIAS_LIMITS.perUser) throw badRequest(`Cabem até ${ALIAS_LIMITS.perUser} apelidos.`);
  await db.query("DELETE FROM user_aliases WHERE user_id = $1 AND NOT (plain_alias = ANY($2::text[]))", [user.id, [...wanted.keys()]]);
  for (const [key, alias] of wanted) {
    await db.query(
      `INSERT INTO user_aliases (user_id, alias, plain_alias, origin, created_by) VALUES ($1, $2, $3, 'self', $1)
       ON CONFLICT (user_id, plain_alias) DO UPDATE SET alias = EXCLUDED.alias`,
      [user.id, alias, key],
    );
  }
  return listUserAliases(db, user.id);
}

export async function learnAlias(db: Db, user: { id: string; name: string }, alias: string, learnedBy: string): Promise<boolean> {
  const clean = cleanAlias(alias);
  if (!isUsableAlias(clean, user.name)) return false;
  const count = await db.query<{ total: number }>("SELECT count(*)::int AS total FROM user_aliases WHERE user_id = $1", [user.id]);
  if ((count.rows[0]?.total ?? 0) >= ALIAS_LIMITS.perUser) return false;
  const inserted = await db.query(
    `INSERT INTO user_aliases (user_id, alias, plain_alias, origin, created_by) VALUES ($1, $2, $3, 'learned', $4)
     ON CONFLICT (user_id, plain_alias) DO NOTHING`,
    [user.id, clean, aliasKey(clean), learnedBy],
  );
  return (inserted.rowCount ?? 0) > 0;
}

export async function aliasesForViewer({ user, pool }: { user: { id: string }; pool: Pool }): Promise<Response> {
  return json({ aliases: await listUserAliases(pool, user.id), limits: ALIAS_LIMITS });
}

export async function saveAliasesForViewer({ request, user, pool }: { request: Request; user: { id: string; name: string }; pool: Pool }): Promise<Response> {
  const body = await readJsonBody(request);
  const aliases = await withTransaction(pool, (db) => replaceOwnAliases(db, user, body.aliases));
  return json({ aliases, limits: ALIAS_LIMITS });
}
