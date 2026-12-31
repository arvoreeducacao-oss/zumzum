import { createHash, randomBytes } from "node:crypto";

export { initialsOf } from "./faces";

export type IdentityEnvironment = {
  allowedDomains: string[];
  devEmail?: string;
  nodeEnv?: string;
};

export type ProxyIdentity = { email: string; preferredName: string | null };

const EMAIL_PATTERN = /^[a-z0-9][a-z0-9._+-]{0,63}@([a-z0-9-]+\.)+[a-z]{2,}$/;
const DEVICE_TOKEN_PREFIX = "aveia_";
const MCP_TOKEN_PREFIX = "aveia_mcp_";
const APP_TOKEN_PREFIX = "aveia_app_";
const WEB_TOKEN_PREFIX = "aveia_web_";
const DEVICE_TOKEN_PATTERN = /^aveia_[A-Za-z0-9_-]{40,64}$/;

export function normalizeEmail(raw: string | null | undefined): string | null {
  if (!raw) return null;
  const email = raw.trim().toLowerCase();
  if (email.length > 254 || !EMAIL_PATTERN.test(email)) return null;
  return email;
}

export function isAllowedEmail(email: string, domains: string[]): boolean {
  const normalized = normalizeEmail(email);
  if (!normalized) return false;
  const domain = normalized.slice(normalized.lastIndexOf("@") + 1);
  return domains.includes(domain);
}

export function cleanPreferredName(raw: string | null): string | null {
  if (!raw) return null;
  const name = raw.replace(/[\u0000-\u001f<>]/g, "").trim();
  if (!name || name.length > 80 || name.includes("@")) return null;
  return name;
}

export function resolveProxyIdentity(
  headers: Headers,
  environment: IdentityEnvironment,
): ProxyIdentity | null {
  const headerEmail = normalizeEmail(headers.get("x-auth-request-email"));
  if (headerEmail) {
    if (!isAllowedEmail(headerEmail, environment.allowedDomains)) return null;
    return {
      email: headerEmail,
      preferredName: cleanPreferredName(headers.get("x-auth-request-preferred-username")),
    };
  }
  if (headers.get("x-auth-request-email")) return null;
  const devEmail = normalizeEmail(environment.devEmail);
  if (devEmail && environment.nodeEnv !== "production") {
    if (!isAllowedEmail(devEmail, environment.allowedDomains)) return null;
    return { email: devEmail, preferredName: null };
  }
  return null;
}

export function extractBearerToken(headers: Headers): string | null {
  const authorization = headers.get("authorization");
  if (!authorization) return null;
  const match = /^Bearer\s+(\S+)$/i.exec(authorization.trim());
  if (!match || !match[1]) return null;
  return DEVICE_TOKEN_PATTERN.test(match[1]) ? match[1] : null;
}

export function generateDeviceToken(kind: "extension" | "mcp" | "app" | "web" = "extension"): string {
  const prefix = kind === "mcp" ? MCP_TOKEN_PREFIX : kind === "app" ? APP_TOKEN_PREFIX : kind === "web" ? WEB_TOKEN_PREFIX : DEVICE_TOKEN_PREFIX;
  return `${prefix}${randomBytes(32).toString("base64url")}`;
}

export function hashDeviceToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function deriveNameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? email;
  const words = local
    .split(/[._+-]+/)
    .filter((word) => word.length > 0 && !/^\d+$/.test(word))
    .map((word) => word.charAt(0).toUpperCase() + word.slice(1));
  return words.length > 0 ? words.join(" ") : local;
}

export function firstNameOf(name: string): string {
  return name.trim().split(/\s+/)[0] ?? name;
}
