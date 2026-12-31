import { createHash, randomBytes } from "node:crypto";
import { parseSealKey, seal, unseal } from "@/lib/calendar/seal";

const AUTH_SERVER = "https://mcp-auth.granola.ai";
const REGISTER_URL = `${AUTH_SERVER}/oauth2/register`;
const AUTHORIZE_URL = `${AUTH_SERVER}/oauth2/authorize`;
const TOKEN_URL = `${AUTH_SERVER}/oauth2/token`;
export const GRANOLA_MCP_URL = "https://mcp.granola.ai/mcp";
export const GRANOLA_CALLBACK_PATH = "/api/granola/callback";
const SCOPES = "openid email profile offline_access";
const TIMEOUT_MILLISECONDS = 15000;
const EXPIRY_MARGIN_MILLISECONDS = 60_000;

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export type GranolaGrant = { clientId: string; accessToken: string; refreshToken: string | null; expiresAt: number };

export type GranolaLogin = { state: string; verifier: string; clientId: string };

export class GranolaRefusal extends Error {
  kind: "revoked" | "unavailable";

  constructor(kind: "revoked" | "unavailable", detail: string) {
    super(detail);
    this.name = "GranolaRefusal";
    this.kind = kind;
  }
}

export class GranolaToolRefusal extends GranolaRefusal {
  byPlan: boolean;

  constructor(detail: string, byPlan: boolean) {
    super("unavailable", detail);
    this.name = "GranolaToolRefusal";
    this.byPlan = byPlan;
  }
}

export class GranolaMeetingRefusal extends GranolaRefusal {
  constructor(detail: string) {
    super("unavailable", detail);
    this.name = "GranolaMeetingRefusal";
  }
}

export function granolaSealKey(env: Record<string, string | undefined> = process.env): Buffer | null {
  return parseSealKey(env.AVEIA_TOKEN_KEY);
}

type GlobalWithGranolaClients = typeof globalThis & { aveiaGranolaClients?: Map<string, Promise<string>> };

function registeredClients(): Map<string, Promise<string>> {
  const holder = globalThis as GlobalWithGranolaClients;
  if (!holder.aveiaGranolaClients) holder.aveiaGranolaClients = new Map();
  return holder.aveiaGranolaClients;
}

async function registerClient(redirectUri: string, fetcher: Fetcher): Promise<string> {
  let response: Response;
  try {
    response = await fetcher(REGISTER_URL, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_name: "ZumZum",
        redirect_uris: [redirectUri],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      }),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    });
  } catch {
    throw new GranolaRefusal("unavailable", "register-offline");
  }
  const said = (await response.json().catch(() => ({}))) as { client_id?: unknown };
  if (!response.ok || typeof said.client_id !== "string") throw new GranolaRefusal("unavailable", `register-${response.status}`);
  return said.client_id;
}

export function granolaClientId(redirectUri: string, fetcher: Fetcher = fetch): Promise<string> {
  const clients = registeredClients();
  const known = clients.get(redirectUri);
  if (known) return known;
  const pending = registerClient(redirectUri, fetcher);
  clients.set(redirectUri, pending);
  pending.catch(() => clients.delete(redirectUri));
  return pending;
}

export function forgetRegisteredClients(): void {
  registeredClients().clear();
}

export function newLogin(clientId: string): GranolaLogin {
  return { state: randomBytes(24).toString("base64url"), verifier: randomBytes(48).toString("base64url"), clientId };
}

export function encodeLogin(login: GranolaLogin): string {
  return Buffer.from(JSON.stringify(login)).toString("base64url");
}

export function decodeLogin(raw: string): GranolaLogin | null {
  try {
    const value = JSON.parse(Buffer.from(raw, "base64url").toString("utf8")) as Partial<GranolaLogin>;
    if (typeof value.state !== "string" || typeof value.verifier !== "string" || typeof value.clientId !== "string") return null;
    return { state: value.state, verifier: value.verifier, clientId: value.clientId };
  } catch {
    return null;
  }
}

export function authorizeUrl(login: GranolaLogin, redirectUri: string): string {
  const url = new URL(AUTHORIZE_URL);
  url.searchParams.set("client_id", login.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", SCOPES);
  url.searchParams.set("state", login.state);
  url.searchParams.set("code_challenge", createHash("sha256").update(login.verifier).digest("base64url"));
  url.searchParams.set("code_challenge_method", "S256");
  url.searchParams.set("resource", GRANOLA_MCP_URL);
  url.searchParams.set("prompt", "consent");
  return url.toString();
}

async function askToken(clientId: string, fields: Record<string, string>, fetcher: Fetcher, now: number): Promise<GranolaGrant> {
  let response: Response;
  try {
    response = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ client_id: clientId, resource: GRANOLA_MCP_URL, ...fields }).toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    });
  } catch {
    throw new GranolaRefusal("unavailable", "token-offline");
  }
  const said = (await response.json().catch(() => ({}))) as Record<string, unknown>;
  if (!response.ok) {
    const reason = typeof said.error === "string" ? said.error : `http-${response.status}`;
    throw new GranolaRefusal(reason === "invalid_grant" || reason === "invalid_client" ? "revoked" : "unavailable", reason);
  }
  if (typeof said.access_token !== "string") throw new GranolaRefusal("unavailable", "no-access-token");
  const expiresIn = Number(said.expires_in) || 3600;
  return {
    clientId,
    accessToken: said.access_token,
    refreshToken: typeof said.refresh_token === "string" ? said.refresh_token : null,
    expiresAt: now + expiresIn * 1000,
  };
}

export function exchangeCode(login: GranolaLogin, code: string, redirectUri: string, fetcher: Fetcher = fetch, now = Date.now()): Promise<GranolaGrant> {
  return askToken(login.clientId, { grant_type: "authorization_code", code, redirect_uri: redirectUri, code_verifier: login.verifier }, fetcher, now);
}

export async function freshGrant(grant: GranolaGrant, fetcher: Fetcher = fetch, now = Date.now()): Promise<GranolaGrant> {
  if (grant.expiresAt - EXPIRY_MARGIN_MILLISECONDS > now) return grant;
  return refreshGrant(grant, fetcher, now);
}

export async function refreshGrant(grant: GranolaGrant, fetcher: Fetcher = fetch, now = Date.now()): Promise<GranolaGrant> {
  if (!grant.refreshToken) throw new GranolaRefusal("revoked", "no-refresh-token");
  const renewed = await askToken(grant.clientId, { grant_type: "refresh_token", refresh_token: grant.refreshToken }, fetcher, now);
  return { ...renewed, refreshToken: renewed.refreshToken ?? grant.refreshToken };
}

export function sealGrant(grant: GranolaGrant, key: Buffer): string {
  return seal(JSON.stringify(grant), key);
}

export function unsealGrant(sealed: string, key: Buffer): GranolaGrant | null {
  const plain = unseal(sealed, key);
  if (!plain) return null;
  try {
    const value = JSON.parse(plain) as Partial<GranolaGrant>;
    if (typeof value.clientId !== "string" || typeof value.accessToken !== "string" || typeof value.expiresAt !== "number") return null;
    return {
      clientId: value.clientId,
      accessToken: value.accessToken,
      refreshToken: typeof value.refreshToken === "string" ? value.refreshToken : null,
      expiresAt: value.expiresAt,
    };
  } catch {
    return null;
  }
}
