import type { Pool } from "pg";
import { claimLink, lockLinks, openLink, type LinkInput, type LinkView } from "./device-links";
import { withTransaction, type Db } from "./db";
import { HttpError, notFound } from "./errors";
import { generateDeviceToken, hashDeviceToken } from "./identity";

import { BROWSER_HEADER, BROWSER_UNLINKED } from "./browser-header";

export { BROWSER_HEADER, BROWSER_UNLINKED };
const BROWSER_TOKEN_PATTERN = /^aveia_web_[A-Za-z0-9_-]{43}$/;
const PENDING_BROWSER_SECONDS = 3600;

export type BrowserDevice = { id: string; claimed: boolean };

export type BrowserSummary = { id: string; label: string; createdAt: string; lastUsedAt: string | null; current: boolean };

export type BrowserStart = { link: LinkView; browser: { id: string; token: string } };

type BrowserRow = { id: string; last_used_at: Date | null };

export function unlinked(): HttpError {
  return new HttpError(403, BROWSER_UNLINKED, "Este navegador não está mais ligado. Ligue de novo com o app do computador.");
}

export function browserToken(headers: Headers): string | null {
  const value = headers.get(BROWSER_HEADER)?.trim() ?? "";
  return BROWSER_TOKEN_PATTERN.test(value) ? value : null;
}

export async function findBrowser(db: Db, userId: string, headers: Headers): Promise<BrowserDevice | null> {
  const token = browserToken(headers);
  if (!token) return null;
  const result = await db.query<BrowserRow>(
    `SELECT id, last_used_at FROM device_tokens
      WHERE token_hash = $1 AND user_id = $2 AND kind = 'web' AND revoked_at IS NULL`,
    [hashDeviceToken(token), userId],
  );
  const row = result.rows[0];
  return row ? { id: row.id, claimed: row.last_used_at !== null } : null;
}

export async function requirePendingBrowser(db: Db, userId: string, headers: Headers): Promise<BrowserDevice> {
  const browser = await findBrowser(db, userId, headers);
  if (!browser) throw unlinked();
  return browser;
}

export async function requireLinkedBrowser(db: Db, userId: string, headers: Headers): Promise<BrowserDevice> {
  const browser = await findBrowser(db, userId, headers);
  if (!browser?.claimed) throw unlinked();
  await db.query(
    `UPDATE device_tokens SET last_used_at = now()
      WHERE id = $1 AND last_used_at < now() - interval '30 seconds'`,
    [browser.id],
  );
  return browser;
}

export async function startBrowserLink(pool: Pool, userId: string, input: LinkInput): Promise<BrowserStart> {
  return withTransaction(pool, async (db) => {
    await lockLinks(db, userId);
    const token = generateDeviceToken("web");
    const inserted = await db.query<{ id: string }>(
      `INSERT INTO device_tokens (user_id, token_hash, label, kind) VALUES ($1, $2, $3, 'web') RETURNING id`,
      [userId, hashDeviceToken(token), input.label],
    );
    const id = inserted.rows[0]!.id;
    await db.query(
      `UPDATE device_link_requests r SET requester_token_id = $2
         FROM device_tokens t
        WHERE r.user_id = $1 AND t.id = r.requester_token_id AND t.user_id = $1 AND t.kind = 'web' AND t.last_used_at IS NULL`,
      [userId, id],
    );
    await db.query(`DELETE FROM device_tokens WHERE user_id = $1 AND kind = 'web' AND last_used_at IS NULL AND id <> $2`, [userId, id]);
    const link = await openLink(db, userId, id, input);
    return { link, browser: { id, token } };
  });
}

export async function claimBrowserKey(pool: Pool, userId: string, browser: BrowserDevice, linkId: string): Promise<{ sealed: string; signature: string }> {
  return withTransaction(pool, async (db) => {
    const delivery = await claimLink(db, userId, browser.id, linkId);
    await db.query(`UPDATE device_tokens SET last_used_at = now() WHERE id = $1`, [browser.id]);
    return delivery;
  });
}

export async function dropPendingBrowser(db: Db, userId: string, browser: BrowserDevice, linkId: string): Promise<void> {
  if (browser.claimed) throw notFound("Esse pedido não está mais aberto.");
  const deleted = await db.query(
    `DELETE FROM device_tokens t
      USING device_link_requests r
      WHERE t.id = $1 AND t.user_id = $2 AND t.kind = 'web' AND t.last_used_at IS NULL
        AND r.id = $3 AND r.requester_token_id = t.id`,
    [browser.id, userId, linkId],
  );
  if ((deleted.rowCount ?? 0) === 0) throw notFound("Esse pedido não está mais aberto.");
}

export async function listBrowsers(db: Db, userId: string, currentId: string | null): Promise<BrowserSummary[]> {
  const result = await db.query<{ id: string; label: string; created_at: Date; last_used_at: Date }>(
    `SELECT id, label, created_at, last_used_at FROM device_tokens
      WHERE user_id = $1 AND kind = 'web' AND revoked_at IS NULL AND last_used_at IS NOT NULL
      ORDER BY last_used_at DESC`,
    [userId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    label: row.label,
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at.toISOString(),
    current: row.id === currentId,
  }));
}

export async function unlinkBrowser(db: Db, userId: string, id: string): Promise<void> {
  const updated = await db.query(
    `UPDATE device_tokens SET revoked_at = now()
      WHERE id = $1 AND user_id = $2 AND kind = 'web' AND revoked_at IS NULL`,
    [id, userId],
  );
  if ((updated.rowCount ?? 0) === 0) throw notFound("Esse navegador já foi desligado.");
  await db.query(`DELETE FROM device_link_requests WHERE requester_token_id = $1`, [id]);
}

export async function deleteStalePendingBrowsers(db: Db): Promise<number> {
  const result = await db.query(
    `DELETE FROM device_tokens
      WHERE kind = 'web' AND last_used_at IS NULL AND created_at < now() - make_interval(secs => $1)`,
    [PENDING_BROWSER_SECONDS],
  );
  return result.rowCount ?? 0;
}
