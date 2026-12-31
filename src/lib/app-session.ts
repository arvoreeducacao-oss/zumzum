import { createHmac, timingSafeEqual } from "node:crypto";
import { isMobileDevice } from "./audio-capture";

export const APP_SESSION_COOKIE = "aveia_app_session";
export const APP_SESSION_SECONDS = 30 * 24 * 60 * 60;
export const APP_CODE_SECONDS = 60;

export type AppGrantPurpose = "session" | "code";

type Env = Record<string, string | undefined>;

const KEY_DERIVATION_LABEL = "aveia-app-session";
const MIN_KEY_CHARS = 32;
const TOKEN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const LIFETIME_SECONDS: Record<AppGrantPurpose, number> = { session: APP_SESSION_SECONDS, code: APP_CODE_SECONDS };

export function appSessionKey(env: Env = process.env): Buffer | null {
  const own = env.AVEIA_APP_SESSION_KEY?.trim();
  if (own && own.length >= MIN_KEY_CHARS) return Buffer.from(own, "utf8");
  const tokenKey = env.AVEIA_TOKEN_KEY?.trim();
  if (tokenKey) return createHmac("sha256", tokenKey).update(KEY_DERIVATION_LABEL).digest();
  return null;
}

export function configuredAppUrl(env: Env = process.env): string | null {
  const raw = env.AVEIA_APP_URL?.trim();
  if (!raw) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  const local = url.hostname === "localhost" || url.hostname === "127.0.0.1";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) return null;
  return url.origin;
}

export function appMirrorUrl(env: Env = process.env): string | null {
  return appSessionKey(env) ? configuredAppUrl(env) : null;
}

function signature(key: Buffer, purpose: AppGrantPurpose, tokenId: string, expiresAt: number): string {
  return createHmac("sha256", key).update(`${purpose}.${tokenId}.${expiresAt}`).digest("base64url");
}

export function signAppGrant(purpose: AppGrantPurpose, tokenId: string, nowMillis: number, key: Buffer): string {
  const expiresAt = Math.floor(nowMillis / 1000) + LIFETIME_SECONDS[purpose];
  return `${tokenId}.${expiresAt}.${signature(key, purpose, tokenId, expiresAt)}`;
}

export function verifyAppGrant(purpose: AppGrantPurpose, value: string | null | undefined, nowMillis: number, key: Buffer | null): string | null {
  if (!key || !value || value.length > 200) return null;
  const parts = value.split(".");
  if (parts.length !== 3) return null;
  const [tokenId, rawExpiresAt, given] = parts as [string, string, string];
  if (!TOKEN_ID_PATTERN.test(tokenId) || !/^\d{1,12}$/.test(rawExpiresAt)) return null;
  const expiresAt = Number(rawExpiresAt);
  if (expiresAt * 1000 <= nowMillis) return null;
  const expected = Buffer.from(signature(key, purpose, tokenId, expiresAt));
  const received = Buffer.from(given);
  if (expected.length !== received.length || !timingSafeEqual(expected, received)) return null;
  return tokenId;
}

export function readCookie(headers: Headers, name: string): string | null {
  const raw = headers.get("cookie");
  if (!raw) return null;
  for (const part of raw.split(";")) {
    const separator = part.indexOf("=");
    if (separator < 0) continue;
    if (part.slice(0, separator).trim() === name) return part.slice(separator + 1).trim();
  }
  return null;
}

export function appSessionTokenId(headers: Headers, nowMillis: number = Date.now(), env: Env = process.env): string | null {
  if (headers.get("x-auth-request-email")) return null;
  return verifyAppGrant("session", readCookie(headers, APP_SESSION_COOKIE), nowMillis, appSessionKey(env));
}

export function isPhoneAppSession(headers: Headers, nowMillis: number = Date.now(), env: Env = process.env): boolean {
  const phone = isMobileDevice({ userAgent: headers.get("user-agent") ?? "", touchPoints: 0 });
  return phone && appSessionTokenId(headers, nowMillis, env) !== null;
}

export function appSessionCookie(value: string, secure: boolean): string {
  return `${APP_SESSION_COOKIE}=${value}; Path=/; Max-Age=${APP_SESSION_SECONDS}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
}
