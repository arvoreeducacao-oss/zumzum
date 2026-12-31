import { aliasKey } from "./alias-key.mjs";

const ALIAS_MAX_CHARS = 40;
const ALIASES_PER_USER = 12;
const ALIAS_SHAPE = /^[\p{L}][\p{L}\p{M}'. -]*$/u;

export function readAliasEntries(parsed) {
  const pairs = Array.isArray(parsed)
    ? parsed.map((item) => [item?.email, item?.name ?? item?.displayName ?? item?.display_name])
    : Object.entries(parsed ?? {});
  return pairs
    .filter(([email, name]) => typeof email === "string" && typeof name === "string")
    .map(([email, name]) => ({
      email: email.trim().toLowerCase(),
      alias: name.replace(/[^\p{L}\p{M}\s'.-]/gu, " ").replace(/\s+/g, " ").trim(),
    }));
}

export async function importAliases(db, entries, { confirm = false } = {}) {
  const summary = { added: 0, already: 0, noUser: 0, skipped: 0 };
  for (const { email, alias } of entries) {
    const found = await db.query(
      "SELECT u.id, u.name, (SELECT count(*)::int FROM user_aliases a WHERE a.user_id = u.id) AS total FROM users u WHERE lower(u.email) = $1",
      [email],
    );
    const user = found.rows[0];
    if (!user) {
      summary.noUser += 1;
      continue;
    }
    const key = aliasKey(alias);
    if (alias.length < 2 || alias.length > ALIAS_MAX_CHARS || !ALIAS_SHAPE.test(alias) || key.length < 2 || key === aliasKey(user.name) || user.total >= ALIASES_PER_USER) {
      summary.skipped += 1;
      continue;
    }
    const existing = await db.query("SELECT 1 FROM user_aliases WHERE user_id = $1 AND plain_alias = $2", [user.id, key]);
    if (existing.rows.length > 0) {
      summary.already += 1;
      continue;
    }
    if (confirm) {
      await db.query(
        `INSERT INTO user_aliases (user_id, alias, plain_alias, origin) VALUES ($1, $2, $3, 'slack')
         ON CONFLICT (user_id, plain_alias) DO NOTHING`,
        [user.id, alias, key],
      );
    }
    summary.added += 1;
  }
  return summary;
}
