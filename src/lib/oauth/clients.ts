import { createHmac, timingSafeEqual } from "node:crypto";

type Env = Record<string, string | undefined>;

export type OAuthClient = { name: string; redirectUris: string[] };

export type RegistrationOutcome = { status: 201 | 400; body: Record<string, unknown> };

export type RedirectIdentity = { name: string; subject: string; host: string; isClaude: boolean };

const KEY_DERIVATION_LABEL = "aveia-oauth-client";
const CLAUDE_HOSTS = new Set(["claude.ai", "claude.com"]);
const LOOPBACK_HOSTS = new Set(["localhost", "127.0.0.1", "[::1]"]);
const MAX_REDIRECT_URIS = 5;
const MAX_REDIRECT_URI_CHARS = 512;
const MAX_CLIENT_NAME_CHARS = 80;
const MAX_CLIENT_ID_CHARS = 4096;
const CONTROL_CHARACTERS = /[\u0000-\u001f\u007f]/g;

export function oauthClientKey(env: Env = process.env): Buffer | null {
  const tokenKey = env.AVEIA_TOKEN_KEY?.trim();
  return tokenKey ? createHmac("sha256", tokenKey).update(KEY_DERIVATION_LABEL).digest() : null;
}

export function isAllowedRedirectUri(raw: string): boolean {
  if (raw.length > MAX_REDIRECT_URI_CHARS || raw.includes("#")) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.username || url.password) return false;
  if (url.protocol === "https:") return true;
  return url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname);
}

export function identifyRedirect(redirectUri: string): RedirectIdentity {
  const { hostname, host } = new URL(redirectUri);
  if (CLAUDE_HOSTS.has(hostname)) return { name: "Claude", subject: "O Claude", host, isClaude: true };
  if (LOOPBACK_HOSTS.has(hostname)) return { name: "App neste computador", subject: "Um app neste computador", host, isClaude: false };
  return { name: host, subject: `O app em ${host}`, host, isClaude: false };
}

function signature(key: Buffer, payload: string): string {
  return createHmac("sha256", key).update(payload).digest("base64url");
}

export function signClientId(client: OAuthClient, key: Buffer): string {
  const payload = Buffer.from(JSON.stringify({ n: client.name, r: client.redirectUris })).toString("base64url");
  return `${payload}.${signature(key, payload)}`;
}

export function verifyClientId(clientId: string | null | undefined, key: Buffer | null): OAuthClient | null {
  if (!key || !clientId || clientId.length > MAX_CLIENT_ID_CHARS) return null;
  const parts = clientId.split(".");
  if (parts.length !== 2) return null;
  const [payload, given] = parts as [string, string];
  const expected = Buffer.from(signature(key, payload));
  const received = Buffer.from(given);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;
  let decoded: { n?: unknown; r?: unknown };
  try {
    decoded = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { n?: unknown; r?: unknown };
  } catch {
    return null;
  }
  if (typeof decoded.n !== "string" || !Array.isArray(decoded.r)) return null;
  if (!decoded.r.every((uri): uri is string => typeof uri === "string")) return null;
  return { name: decoded.n, redirectUris: decoded.r };
}

function invalid(error: "invalid_redirect_uri" | "invalid_client_metadata", description: string): RegistrationOutcome {
  return { status: 400, body: { error, error_description: description } };
}

function listIncludes(value: unknown, required: string): boolean {
  return value === undefined || (Array.isArray(value) && value.includes(required));
}

export function registerClient(metadata: unknown, key: Buffer, nowMillis: number): RegistrationOutcome {
  if (!metadata || typeof metadata !== "object" || Array.isArray(metadata)) {
    return invalid("invalid_client_metadata", "O corpo precisa ser um objeto JSON.");
  }
  const fields = metadata as Record<string, unknown>;
  const redirectUris = fields.redirect_uris;
  if (!Array.isArray(redirectUris) || redirectUris.length === 0 || redirectUris.length > MAX_REDIRECT_URIS) {
    return invalid("invalid_redirect_uri", `Mande de 1 a ${MAX_REDIRECT_URIS} endereços de volta em redirect_uris.`);
  }
  if (!redirectUris.every((uri): uri is string => typeof uri === "string" && isAllowedRedirectUri(uri))) {
    return invalid("invalid_redirect_uri", "Todo endereço de volta precisa ser https, ou http em localhost, sem # nem senha.");
  }
  if (!listIncludes(fields.grant_types, "authorization_code") || !listIncludes(fields.response_types, "code")) {
    return invalid("invalid_client_metadata", "O ZumZum só aceita authorization_code com response_type code.");
  }
  const askedName = typeof fields.client_name === "string" ? fields.client_name.replace(CONTROL_CHARACTERS, "").trim() : "";
  const name = (askedName || new URL(redirectUris[0]!).host).slice(0, MAX_CLIENT_NAME_CHARS);
  return {
    status: 201,
    body: {
      client_id: signClientId({ name, redirectUris }, key),
      client_id_issued_at: Math.floor(nowMillis / 1000),
      client_name: name,
      redirect_uris: redirectUris,
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    },
  };
}
