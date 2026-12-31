import type { Pool } from "pg";
import { primaryPublicUrl } from "./config";
import { forgetConnectorOfToken } from "./connectors";
import { withTransaction } from "./db";
import { notFound } from "./errors";
import { isUuid, json, readJsonBody, type AppRouteInput } from "./http";
import { createDeviceToken, listDevices, revokeDevice, type DeviceSummary } from "./users";

type NoParams = Record<string, string>;

const DEFAULT_LABEL = "Assistente";

export type AssistantEntry = DeviceSummary & { endToEnd: boolean };

export async function listAssistantEntries(pool: Pool, userId: string): Promise<AssistantEntry[]> {
  const devices = await listDevices(pool, userId, "mcp");
  if (devices.length === 0) return [];
  const connected = await pool.query<{ token_id: string }>("SELECT token_id FROM connector_keys WHERE user_id = $1 AND token_id = ANY($2::uuid[])", [userId, devices.map((device) => device.id)]);
  const withKeys = new Set(connected.rows.map((row) => row.token_id));
  return devices.map((device) => ({ ...device, endToEnd: withKeys.has(device.id) }));
}

export async function listAssistantTokens({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  return json({ tokens: await listAssistantEntries(pool, user.id) });
}

export async function listAssistantTokensForApp({ request, user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  return json({ tokens: await listAssistantEntries(pool, user.id), endpoint: `${primaryPublicUrl(request)}/api/mcp` });
}

export async function createAssistantToken({ request, user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const body = await readJsonBody(request);
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : DEFAULT_LABEL;
  const created = await createDeviceToken(pool, user.id, label, "mcp");
  return json({ token: created.token, entry: created.device }, { status: 201 });
}

export async function revokeAssistantToken({ user, params, pool }: AppRouteInput<{ id: string }>): Promise<Response> {
  if (!isUuid(params.id)) throw notFound("Não encontrei esse token.");
  const revoked = await withTransaction(pool, async (db) => {
    if (!(await revokeDevice(db, user.id, params.id, "mcp"))) return false;
    await forgetConnectorOfToken(db, user.id, params.id);
    return true;
  });
  if (!revoked) throw notFound("Não encontrei esse token.");
  return json({ ok: true });
}
