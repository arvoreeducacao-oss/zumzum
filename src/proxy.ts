import { NextResponse, type NextRequest } from "next/server";
import { aliasRedirectTarget } from "./lib/alias-redirect";
import { appSessionTokenId } from "./lib/app-session";
import { FIREFOX_PACKAGE_PATH, FIREFOX_UPDATES_PATH } from "./lib/extension-install";
import { allowedDomains } from "./lib/config";
import { contentSecurityPolicy, createNonce, CSP_HEADER, DOCUMENT_CACHE_CONTROL, NONCE_HEADER, servesDocument } from "./lib/content-security";
import { resolveProxyIdentity } from "./lib/identity";
import { OAUTH_PUBLIC_PATHS } from "./lib/oauth/metadata";

const FORGEABLE_HEADER_PREFIX = "x-auth-request-";
const PUBLIC_EXTENSION_PATHS = new Set([FIREFOX_PACKAGE_PATH, FIREFOX_UPDATES_PATH]);
const OAUTH_PATHS = new Set(OAUTH_PUBLIC_PATHS);

export function proxy(request: NextRequest): NextResponse {
  const nonce = createNonce();
  const policy = contentSecurityPolicy(nonce, process.env.NODE_ENV === "development", request.nextUrl.pathname);
  const response = route(request, nonce, policy);
  response.headers.set(CSP_HEADER, policy);
  if (servesDocument(request.nextUrl.pathname, request.headers.get("accept"))) response.headers.set("cache-control", DOCUMENT_CACHE_CONTROL);
  return response;
}

function withPolicy(headers: Headers, nonce: string, policy: string): Headers {
  headers.set(NONCE_HEADER, nonce);
  headers.set(CSP_HEADER, policy);
  return headers;
}

function route(request: NextRequest, nonce: string, policy: string): NextResponse {
  const { pathname } = request.nextUrl;
  if (pathname === "/healthz") return NextResponse.next();
  const redirectTo = appSessionTokenId(request.headers) ? null : aliasRedirectTarget({ method: request.method, headers: request.headers, pathname, search: request.nextUrl.search });
  if (redirectTo) return NextResponse.redirect(redirectTo, { status: 302, headers: { "cache-control": "no-store" } });
  if (pathname === "/api/ext" || pathname.startsWith("/api/ext/") || pathname === "/api/app" || pathname.startsWith("/api/app/") || pathname === "/api/mcp" || pathname.startsWith("/api/colmeia/") || pathname.startsWith("/api/enxame/") || PUBLIC_EXTENSION_PATHS.has(pathname) || OAUTH_PATHS.has(pathname)) {
    const headers = withPolicy(new Headers(request.headers), nonce, policy);
    for (const name of [...headers.keys()]) {
      if (name.toLowerCase().startsWith(FORGEABLE_HEADER_PREFIX)) headers.delete(name);
    }
    return NextResponse.next({ request: { headers } });
  }
  const domains = allowedDomains();
  if (domains.length === 0) {
    return new NextResponse("O ZumZum precisa da variável ALLOWED_DOMAINS com os domínios de e-mail aceitos.", {
      status: 503,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  const forwarded = { request: { headers: withPolicy(new Headers(request.headers), nonce, policy) } };
  if (appSessionTokenId(request.headers)) return NextResponse.next(forwarded);
  const identity = resolveProxyIdentity(request.headers, {
    allowedDomains: domains,
    devEmail: process.env.AVEIA_DEV_EMAIL,
    nodeEnv: process.env.NODE_ENV,
  });
  if (!identity) {
    return new NextResponse("Entre com o Google para abrir o ZumZum.", {
      status: 401,
      headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
    });
  }
  return NextResponse.next(forwarded);
}

export const config = {
  matcher: ["/((?!_next/static|_next/image|icon.svg|logo.svg|favicon.ico|manifest.webmanifest|apple-icon.png|pwa/|atalho/).*)"],
};
