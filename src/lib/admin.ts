import { forbidden } from "./errors";
import { normalizeEmail } from "./identity";

type Env = Record<string, string | undefined>;

export function adminEmails(env: Env = process.env): string[] {
  const raw = env.AVEIA_ADMIN_EMAILS;
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => normalizeEmail(entry))
    .filter((email): email is string => email !== null);
}

export function isAdmin(email: string, env: Env = process.env): boolean {
  const normalized = normalizeEmail(email);
  return normalized !== null && adminEmails(env).includes(normalized);
}

export function requireAdmin(user: { email: string }, env: Env = process.env): void {
  if (!isAdmin(user.email, env)) throw forbidden("Só quem administra o ZumZum mexe nos times.");
}

export function usageViewerEmails(env: Env = process.env): string[] {
  const raw = env.AVEIA_USAGE_EMAILS;
  if (!raw) return [];
  return raw
    .split(",")
    .map((entry) => normalizeEmail(entry))
    .filter((email): email is string => email !== null);
}

export function canSeeUsage(email: string, env: Env = process.env): boolean {
  const normalized = normalizeEmail(email);
  return normalized !== null && usageViewerEmails(env).includes(normalized);
}
