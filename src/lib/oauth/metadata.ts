export const MCP_PATH = "/api/mcp";
export const AUTHORIZE_PATH = "/oauth/authorize";
export const TOKEN_PATH = "/api/oauth/token";
export const REGISTER_PATH = "/api/oauth/register";
export const PROTECTED_RESOURCE_PATH = "/.well-known/oauth-protected-resource";
export const MCP_PROTECTED_RESOURCE_PATH = `${PROTECTED_RESOURCE_PATH}${MCP_PATH}`;
export const AUTHORIZATION_SERVER_PATH = "/.well-known/oauth-authorization-server";

export const OAUTH_PUBLIC_PATHS: readonly string[] = [
  PROTECTED_RESOURCE_PATH,
  MCP_PROTECTED_RESOURCE_PATH,
  AUTHORIZATION_SERVER_PATH,
  REGISTER_PATH,
  TOKEN_PATH,
];

export function protectedResourceMetadata(baseUrl: string) {
  return {
    resource: `${baseUrl}${MCP_PATH}`,
    authorization_servers: [baseUrl],
    bearer_methods_supported: ["header"],
    resource_name: "ZumZum",
  };
}

export function authorizationServerMetadata(baseUrl: string) {
  return {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}${AUTHORIZE_PATH}`,
    token_endpoint: `${baseUrl}${TOKEN_PATH}`,
    registration_endpoint: `${baseUrl}${REGISTER_PATH}`,
    response_types_supported: ["code"],
    grant_types_supported: ["authorization_code"],
    code_challenge_methods_supported: ["S256"],
    token_endpoint_auth_methods_supported: ["none"],
  };
}

export function bearerChallenge(baseUrl: string | null): string {
  if (!baseUrl) return 'Bearer realm="aveia"';
  return `Bearer realm="aveia", resource_metadata="${baseUrl}${MCP_PROTECTED_RESOURCE_PATH}"`;
}
