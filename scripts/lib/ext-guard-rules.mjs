const FORGEABLE_HEADER_PREFIX = "x-auth-request-";
const EXT_PREFIXES = ["/api/ext/", "/api/app/"];
const MCP_PATH = "/api/mcp";
const PUBLIC_EXTENSION_PATHS = ["/extensao/aveia-firefox.xpi", "/extensao/firefox-updates.json"];
const OAUTH_PUBLIC_PATHS = [
  "/.well-known/oauth-protected-resource",
  "/.well-known/oauth-protected-resource/api/mcp",
  "/.well-known/oauth-authorization-server",
  "/api/oauth/register",
  "/api/oauth/token",
];

export function isSafeExtPath(rawUrl) {
  if (typeof rawUrl !== "string" || !EXT_PREFIXES.some((prefix) => rawUrl.startsWith(prefix))) return false;
  const path = rawUrl.split("?")[0];
  if (path.includes("\\") || path.includes("//")) return false;
  let decoded = path;
  for (let round = 0; round < 3; round += 1) {
    let next;
    try {
      next = decodeURIComponent(decoded);
    } catch {
      return false;
    }
    if (next === decoded) break;
    decoded = next;
  }
  if (decoded.includes("..") || decoded.includes("\\") || decoded.includes("\u0000")) return false;
  return /^\/api\/(ext|app)\/[A-Za-z0-9/_.-]+$/.test(decoded);
}

export function isSafeMcpPath(rawUrl) {
  return rawUrl === MCP_PATH || rawUrl === `${MCP_PATH}?`;
}

export function isSafePublicExtensionPath(rawUrl) {
  return PUBLIC_EXTENSION_PATHS.includes(rawUrl);
}

export function isSafeOAuthPath(rawUrl) {
  return OAUTH_PUBLIC_PATHS.includes(rawUrl);
}

export function isSafeGuardPath(rawUrl) {
  return isSafeExtPath(rawUrl) || isSafeMcpPath(rawUrl) || isSafePublicExtensionPath(rawUrl) || isSafeOAuthPath(rawUrl);
}

export function withoutForgeableHeaders(headers) {
  const kept = {};
  for (const [name, value] of Object.entries(headers)) {
    if (name.toLowerCase().startsWith(FORGEABLE_HEADER_PREFIX)) continue;
    kept[name] = value;
  }
  return kept;
}
