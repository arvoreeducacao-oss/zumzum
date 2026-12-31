import { aliasForHost, configuredPublicUrl } from "./config";

type Env = Record<string, string | undefined>;

const KEPT_PREFIXES = ["/api", "/mcp", "/oauth2", "/oauth", "/healthz", "/.well-known", "/_next", "/extensao", "/conectar-extensao", "/configuracoes/extensao", "/atalho", "/pwa", "/privacidade", "/manifest.webmanifest"];

function keptOnAlias(pathname: string): boolean {
  if (KEPT_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`))) return true;
  const last = pathname.slice(pathname.lastIndexOf("/") + 1);
  return last.includes(".");
}

export function aliasRedirectsOn(env: Env = process.env): boolean {
  return env.AVEIA_ALIAS_REDIRECT?.trim().toLowerCase() === "on";
}

export function aliasRedirectTarget(request: { method: string; headers: Headers; pathname: string; search: string }, env: Env = process.env): string | null {
  if (!aliasRedirectsOn(env)) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (!(request.headers.get("accept") ?? "").toLowerCase().includes("text/html")) return null;
  if (keptOnAlias(request.pathname)) return null;
  const primary = configuredPublicUrl(env);
  if (!primary || !aliasForHost(request.headers, env)) return null;
  return `${new URL(primary).origin}${request.pathname}${request.search}`;
}
