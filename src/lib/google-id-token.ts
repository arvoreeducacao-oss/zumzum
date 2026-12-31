import { createPublicKey, verify, type JsonWebKey } from "node:crypto";
import { isAllowedEmail, normalizeEmail } from "./identity";

export type GoogleKey = JsonWebKey & { kid?: string };
export type GooglePerson = { email: string; name: string | null };

const GOOGLE_KEYS_URL = "https://www.googleapis.com/oauth2/v3/certs";
const GOOGLE_ISSUERS = new Set(["https://accounts.google.com", "accounts.google.com"]);
const CLOCK_SKEW_SECONDS = 60;
const DEFAULT_KEYS_LIFETIME_SECONDS = 5 * 60;
const MAX_KEYS_LIFETIME_SECONDS = 24 * 60 * 60;
export const SIGN_IN_TOKEN_MAX_AGE_SECONDS = 10 * 60;

type Env = Record<string, string | undefined>;

let cachedKeys: { keys: GoogleKey[]; expiresAt: number } | null = null;

export function googleAppClientIds(env: Env = process.env): string[] {
  return (env.GOOGLE_APP_CLIENT_IDS ?? "")
    .split(",")
    .map((id) => id.trim())
    .filter((id) => id.length > 0);
}

function keysLifetimeSeconds(cacheControl: string | null): number {
  const announced = Number(/(?:^|[\s,])max-age=(\d+)/i.exec(cacheControl ?? "")?.[1] ?? DEFAULT_KEYS_LIFETIME_SECONDS);
  return Math.min(announced, MAX_KEYS_LIFETIME_SECONDS);
}

export async function fetchGoogleKeys(request: typeof fetch = fetch, nowMs: number = Date.now()): Promise<GoogleKey[]> {
  if (cachedKeys && nowMs < cachedKeys.expiresAt) return cachedKeys.keys;
  const response = await request(GOOGLE_KEYS_URL, { signal: AbortSignal.timeout(10_000) });
  if (!response.ok) throw new Error(`google keys answered ${response.status}`);
  const body = (await response.json()) as { keys?: GoogleKey[] };
  const keys = body.keys ?? [];
  if (keys.length > 0) {
    cachedKeys = { keys, expiresAt: nowMs + keysLifetimeSeconds(response.headers.get("cache-control")) * 1000 };
  }
  return keys;
}

function decode(segment: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(Buffer.from(segment, "base64url").toString("utf8"));
    return typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

function signedByGoogle(parts: [string, string, string], keys: GoogleKey[]): boolean {
  const header = decode(parts[0]);
  if (!header || header.alg !== "RS256" || typeof header.kid !== "string") return false;
  const jwk = keys.find((key) => key.kty === "RSA" && key.kid === header.kid);
  if (!jwk) return false;
  try {
    const key = createPublicKey({ key: jwk, format: "jwk" });
    return verify("RSA-SHA256", Buffer.from(`${parts[0]}.${parts[1]}`), key, Buffer.from(parts[2], "base64url"));
  } catch {
    return false;
  }
}

export function personOfGoogleToken(
  token: string,
  options: { keys: GoogleKey[]; clientIds: string[]; domains: string[]; nowSeconds: number },
): GooglePerson | null {
  const parts = token.split(".");
  if (parts.length !== 3 || !signedByGoogle(parts as [string, string, string], options.keys)) return null;
  const claims = decode(parts[1]!);
  if (!claims) return null;
  const { iss, aud, exp, iat, hd } = claims;
  if (typeof iss !== "string" || !GOOGLE_ISSUERS.has(iss)) return null;
  if (typeof aud !== "string" || !options.clientIds.includes(aud)) return null;
  if (typeof exp !== "number" || exp + CLOCK_SKEW_SECONDS < options.nowSeconds) return null;
  if (typeof iat !== "number" || iat > options.nowSeconds + CLOCK_SKEW_SECONDS) return null;
  if (options.nowSeconds - iat > SIGN_IN_TOKEN_MAX_AGE_SECONDS) return null;
  if (claims.email_verified !== true && claims.email_verified !== "true") return null;
  const email = typeof claims.email === "string" ? normalizeEmail(claims.email) : null;
  if (!email || !isAllowedEmail(email, options.domains)) return null;
  if (typeof hd !== "string" || !options.domains.includes(hd.toLowerCase())) return null;
  return { email, name: typeof claims.name === "string" ? claims.name : null };
}
