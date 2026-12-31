import type { Pool } from "pg";
import { unlinkBrowser } from "./browser-devices";
import { withTransaction, type Db } from "./db";
import { HttpError, notFound } from "./errors";
import { SHORTCUT_TOKEN_LABEL } from "./phone-recording";
import { revokeDevice } from "./users";

export type LinkedDeviceKind = "app" | "web";

export type LinkedDevice = {
  id: string;
  kind: LinkedDeviceKind;
  label: string;
  createdAt: string;
  lastUsedAt: string | null;
  current: boolean;
};

type DeviceRow = { id: string; kind: LinkedDeviceKind; label: string; created_at: Date; last_used_at: Date | null };

const LEGACY_APP_LABEL = /^App (?:em|no) (.*)$/;
const LINKED = `user_id = $1 AND revoked_at IS NULL AND last_used_at IS NOT NULL AND (kind = 'web' OR (kind = 'app' AND label <> $2))`;

function systemOf(platform: string): string | null {
  if (/mac/i.test(platform)) return "Mac";
  if (/win/i.test(platform)) return "Windows";
  if (/linux|x11/i.test(platform)) return "Linux";
  return null;
}

export function readableLabel(kind: LinkedDeviceKind, label: string): string {
  if (kind !== "app") return label;
  const legacy = LEGACY_APP_LABEL.exec(label);
  if (!legacy) return label;
  const system = systemOf(legacy[1] ?? "");
  return system ? `Computador com ${system}` : "Computador";
}

export async function listLinkedDevices(db: Db, userId: string, currentId: string): Promise<LinkedDevice[]> {
  const result = await db.query<DeviceRow>(
    `SELECT id, kind, label, created_at, last_used_at FROM device_tokens
      WHERE ${LINKED}
      ORDER BY id = $3 DESC, kind ASC, last_used_at DESC`,
    [userId, SHORTCUT_TOKEN_LABEL, currentId],
  );
  return result.rows.map((row) => ({
    id: row.id,
    kind: row.kind,
    label: readableLabel(row.kind, row.label),
    createdAt: row.created_at.toISOString(),
    lastUsedAt: row.last_used_at ? row.last_used_at.toISOString() : null,
    current: row.id === currentId,
  }));
}

export async function unlinkDevice(pool: Pool, userId: string, currentId: string, id: string): Promise<void> {
  if (id === currentId) throw new HttpError(409, "current-device", "Este computador não se desliga por aqui.");
  await withTransaction(pool, async (db) => {
    const found = await db.query<{ kind: LinkedDeviceKind }>(`SELECT kind FROM device_tokens WHERE id = $3 AND ${LINKED} FOR UPDATE`, [userId, SHORTCUT_TOKEN_LABEL, id]);
    const kind = found.rows[0]?.kind;
    if (kind === "web") return unlinkBrowser(db, userId, id);
    if (kind !== "app" || !(await revokeDevice(db, userId, id, "app"))) throw notFound("Esse aparelho já foi desligado.");
    await db.query(`DELETE FROM device_link_requests WHERE requester_token_id = $1`, [id]);
  });
}

export async function nameCurrentDevice(db: Db, userId: string, currentId: string, label: string): Promise<void> {
  await db.query(
    `UPDATE device_tokens SET label = $3
      WHERE id = $1 AND user_id = $2 AND kind = 'app' AND revoked_at IS NULL AND label <> $3 AND label <> $4`,
    [currentId, userId, label, SHORTCUT_TOKEN_LABEL],
  );
}
