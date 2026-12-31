export const NONCE_HEADER = "x-nonce";
export const CSP_HEADER = "content-security-policy";

export function createNonce(): string {
  const bytes = globalThis.crypto.getRandomValues(new Uint8Array(16));
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export const OAUTH_CONSENT_PATH = "/oauth/authorize";

export const DOCUMENT_CACHE_CONTROL = "private, no-cache, no-store, max-age=0, must-revalidate, no-transform";

export function servesDocument(pathname: string, accept: string | null): boolean {
  if (pathname === "/api" || pathname.startsWith("/api/")) return false;
  return (accept ?? "").includes("text/html");
}

export function contentSecurityPolicy(nonce: string, development = false, pathname = "/"): string {
  const scripts = [`'self'`, `'nonce-${nonce}'`, `'strict-dynamic'`, `'wasm-unsafe-eval'`];
  if (development) scripts.push(`'unsafe-eval'`);
  return [
    "default-src 'self'",
    `script-src ${scripts.join(" ")}`,
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://*.googleusercontent.com",
    "media-src 'self' blob:",
    "font-src 'self'",
    development ? "connect-src 'self' ws: wss:" : "connect-src 'self'",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "object-src 'none'",
    "base-uri 'none'",
    "frame-ancestors 'none'",
    "frame-src 'none'",
    ...(pathname === OAUTH_CONSENT_PATH ? [] : ["form-action 'self'"]),
  ].join("; ");
}
