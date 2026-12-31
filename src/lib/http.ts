import type { Pool } from "pg";
import { appSessionTokenId } from "./app-session";
import { allowedDomains, LIMITS } from "./config";
import { getPool } from "./db";
import { HttpError } from "./errors";
import { resolveProxyIdentity } from "./identity";
import { ensureUser, findAppSessionUser, isRevokedDevice, resolveDevice, resolveDeviceUser, type DeviceTokenKind, type User } from "./users";

export const DEVICE_UNLINKED = "device-unlinked";

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_PATTERN.test(value);
}

export function json(body: unknown, init: ResponseInit = {}): Response {
  const headers = new Headers(init.headers);
  headers.set("content-type", "application/json; charset=utf-8");
  headers.set("cache-control", "no-store");
  return new Response(JSON.stringify(body), { ...init, headers });
}

export async function readBodyBytes(request: Pick<Request, "headers" | "body">, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new HttpError(413, "too-large", "O envio passou do tamanho permitido.");
  }
  if (!request.body) return new Uint8Array();
  const reader = request.body.getReader();
  const parts: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > maxBytes) {
      await reader.cancel().catch(() => {});
      throw new HttpError(413, "too-large", "O envio passou do tamanho permitido.");
    }
    parts.push(value);
  }
  if (Number.isFinite(declared) && declared > total) {
    throw new HttpError(413, "truncated", "O envio chegou cortado no servidor e não foi aproveitado.");
  }
  const merged = new Uint8Array(total);
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

export async function readJsonBody(
  request: Request,
  maxBytes: number = LIMITS.jsonBodyBytes,
): Promise<Record<string, unknown>> {
  const bytes = await readBodyBytes(request, maxBytes);
  if (bytes.byteLength === 0) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder().decode(bytes));
  } catch {
    throw new HttpError(400, "invalid-json", "O corpo da requisição não é um JSON válido.");
  }
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new HttpError(400, "invalid-json", "O corpo da requisição precisa ser um objeto.");
  }
  return parsed as Record<string, unknown>;
}

export function assertSameOrigin(request: Request): void {
  if (request.method === "GET" || request.method === "HEAD") return;
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    throw new HttpError(403, "cross-site", "Requisição vinda de outro site.");
  }
  const origin = request.headers.get("origin");
  if (origin) {
    const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
    let originHost: string | null = null;
    try {
      originHost = new URL(origin).host;
    } catch {
      originHost = null;
    }
    if (!originHost || !host || originHost !== host) {
      throw new HttpError(403, "cross-site", "Requisição vinda de outro site.");
    }
  }
}

export async function resolveAppUser(headers: Headers, pool: Pool): Promise<User | null> {
  const appTokenId = appSessionTokenId(headers);
  if (appTokenId) {
    const appUser = await findAppSessionUser(pool, appTokenId, allowedDomains());
    if (appUser) return appUser;
  }
  const identity = resolveProxyIdentity(headers, {
    allowedDomains: allowedDomains(),
    devEmail: process.env.AVEIA_DEV_EMAIL,
    nodeEnv: process.env.NODE_ENV,
  });
  if (!identity) return null;
  return ensureUser(pool, identity);
}

export function errorResponse(error: unknown, extraHeaders?: HeadersInit): Response {
  if (error instanceof HttpError) {
    return json({ error: error.code, message: error.message }, { status: error.status, headers: extraHeaders });
  }
  console.error("[aveia] erro inesperado", error);
  return json(
    { error: "internal", message: "Não consegui terminar agora. Tente de novo." },
    { status: 500, headers: extraHeaders },
  );
}

type RouteContext<Params> = { params: Promise<Params> };

export type AppRouteInput<Params> = {
  request: Request;
  user: User;
  params: Params;
  pool: Pool;
};

export function appRoute<Params = Record<string, string>>(
  handler: (input: AppRouteInput<Params>) => Promise<Response>,
) {
  return async (request: Request, context: RouteContext<Params>): Promise<Response> => {
    try {
      const pool = getPool();
      const user = await resolveAppUser(request.headers, pool);
      if (!user) {
        throw new HttpError(401, "unauthenticated", "Entre com o Google para continuar.");
      }
      assertSameOrigin(request);
      const params = await context.params;
      return await handler({ request, user, params, pool });
    } catch (error) {
      return errorResponse(error);
    }
  };
}

const EXTENSION_ORIGIN_PATTERN = /^(chrome-extension|moz-extension):\/\/[a-z0-9-]+$/i;

export function extensionCorsHeaders(request: Request): Headers {
  const headers = new Headers({ vary: "Origin" });
  const origin = request.headers.get("origin");
  if (origin && EXTENSION_ORIGIN_PATTERN.test(origin)) {
    headers.set("access-control-allow-origin", origin);
    headers.set("access-control-allow-methods", "GET, POST, OPTIONS");
    headers.set("access-control-allow-headers", "authorization, content-type");
    headers.set("access-control-max-age", "600");
  }
  return headers;
}

export function extensionPreflight(request: Request): Response {
  return new Response(null, { status: 204, headers: extensionCorsHeaders(request) });
}

async function refusedDevice(pool: Pool, headers: Headers, kind: DeviceTokenKind): Promise<HttpError> {
  if (kind === "app" && (await isRevokedDevice(pool, headers, kind))) {
    return new HttpError(401, DEVICE_UNLINKED, "Este aparelho foi desligado da sua conta.");
  }
  return new HttpError(401, "unauthenticated", "Token de dispositivo ausente, inválido ou revogado.");
}

export type ExtRouteInput = { request: Request; user: User; pool: Pool };

export function extRoute(handler: (input: ExtRouteInput) => Promise<Response>, kind: DeviceTokenKind = "extension") {
  return async (request: Request): Promise<Response> => {
    const cors = extensionCorsHeaders(request);
    try {
      const pool = getPool();
      const user = await resolveDeviceUser(pool, request.headers, allowedDomains(), kind);
      if (!user) throw await refusedDevice(pool, request.headers, kind);
      const response = await handler({ request, user, pool });
      cors.forEach((value, key) => response.headers.set(key, value));
      return response;
    } catch (error) {
      return errorResponse(error, cors);
    }
  };
}

export function appTokenRoute<Params = Record<string, string>>(handler: (input: AppRouteInput<Params>) => Promise<Response>) {
  return async (request: Request, context: RouteContext<Params>): Promise<Response> => {
    const params = await context.params;
    return extRoute(({ request: incoming, user, pool }) => handler({ request: incoming, user, pool, params }), "app")(request);
  };
}

export type AppDeviceRouteInput<Params> = AppRouteInput<Params> & { deviceId: string };

export function appDeviceRoute<Params = Record<string, string>>(handler: (input: AppDeviceRouteInput<Params>) => Promise<Response>) {
  return async (request: Request, context: RouteContext<Params>): Promise<Response> => {
    try {
      const pool = getPool();
      const device = await resolveDevice(pool, request.headers, allowedDomains(), "app");
      if (!device) throw await refusedDevice(pool, request.headers, "app");
      const params = await context.params;
      return await handler({ request, user: device.user, params, pool, deviceId: device.tokenId });
    } catch (error) {
      return errorResponse(error);
    }
  };
}
