import { HttpError } from "./errors";
import { readJsonBody, json, type AppRouteInput, type ExtRouteInput } from "./http";
import { requireEndToEnd } from "./e2e-keys";
import { parseSealedFields, parseWraps } from "./e2e-meetings";
import { CONVERT_BODY_BYTES, convertLegacyMeeting, MAX_CONVERT_WRAPS, listLegacyMeetings, parseRevision, parseSealedBlocks, readLegacyMeeting, type LegacyScope } from "./e2e-legacy";
import { normalizeEmail } from "./identity";

export function conversionFor(user: { email: string }, env: NodeJS.ProcessEnv = process.env): boolean {
  if (env.AVEIA_E2E_CONVERT?.trim() === "on") return true;
  const email = normalizeEmail(user.email);
  if (email === null) return false;
  return (env.AVEIA_E2E_CONVERT_EMAILS ?? "").split(",").some((listed) => normalizeEmail(listed) === email);
}

export function conversionScope(env: NodeJS.ProcessEnv = process.env): LegacyScope {
  const scope = env.AVEIA_E2E_CONVERT_SCOPE?.trim().toLowerCase() ?? "";
  return scope === "" || scope === "all" ? "all" : "private";
}

function requireConversion(user: { email: string }): void {
  if (!conversionFor(user)) throw new HttpError(409, "convert-off", "A conversão das reuniões antigas está pausada.");
}

export async function readLegacyList({ request, user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  if (!conversionFor(user)) return json({ ids: [], total: 0, next: null });
  const after = new URL(request.url).searchParams.get("after");
  return json(await listLegacyMeetings(pool, user.id, after && after.length <= 64 ? after : null, conversionScope()));
}

export async function readLegacy({ user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  requireConversion(user);
  return json({ meeting: await readLegacyMeeting(pool, params.id, user, conversionScope()) });
}

export async function convertLegacy({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  requireConversion(user);
  const body = (await readJsonBody(request, CONVERT_BODY_BYTES)) as { revision?: unknown; fields?: unknown; wraps?: unknown; blocks?: unknown };
  const input = { revision: parseRevision(body.revision), fields: parseSealedFields(body.fields), wraps: parseWraps(body.wraps, MAX_CONVERT_WRAPS), blocks: parseSealedBlocks(body.blocks) };
  return json(await convertLegacyMeeting(pool, params.id, user, input, conversionScope()));
}
