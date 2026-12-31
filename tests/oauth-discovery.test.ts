import { afterEach, describe, expect, it } from "vitest";
import { oauthClientKey, verifyClientId } from "@/lib/oauth/clients";
import { authorizationServerResponse, handleClientRegistration, mcpBearerChallenge, protectedResourceResponse } from "@/lib/oauth/http";

const BASE = "https://aveia.exemplo.com";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const saved = { tokenKey: process.env.AVEIA_TOKEN_KEY, publicUrl: process.env.AVEIA_PUBLIC_URL };

function restore(name: "AVEIA_TOKEN_KEY" | "AVEIA_PUBLIC_URL", value: string | undefined) {
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
}

function turnLoginOn() {
  process.env.AVEIA_TOKEN_KEY = "k".repeat(44);
  process.env.AVEIA_PUBLIC_URL = BASE;
}

function turnLoginOff() {
  delete process.env.AVEIA_TOKEN_KEY;
  process.env.AVEIA_PUBLIC_URL = BASE;
}

function register(body: string, headers: Record<string, string> = {}) {
  return handleClientRegistration(
    new Request(`${BASE}/api/oauth/register`, { method: "POST", headers: { "content-type": "application/json", ...headers }, body }),
  );
}

afterEach(() => {
  restore("AVEIA_TOKEN_KEY", saved.tokenKey);
  restore("AVEIA_PUBLIC_URL", saved.publicUrl);
});

describe("OAuth discovery while the assistant login is off", () => {
  it("hides discovery and registration, and the 401 keeps pointing at the token", async () => {
    turnLoginOff();
    expect(protectedResourceResponse(new Request(`${BASE}/.well-known/oauth-protected-resource`)).status).toBe(404);
    expect(authorizationServerResponse(new Request(`${BASE}/.well-known/oauth-authorization-server`)).status).toBe(404);
    expect((await register(JSON.stringify({ redirect_uris: [CLAUDE_CALLBACK] }))).status).toBe(404);
    expect(mcpBearerChallenge(new Request(`${BASE}/api/mcp`))).toBe('Bearer realm="aveia"');
  });
});

describe("OAuth discovery while the assistant login is on", () => {
  it("points the 401 at the resource metadata", () => {
    turnLoginOn();
    expect(mcpBearerChallenge(new Request(`${BASE}/api/mcp`))).toBe(
      `Bearer realm="aveia", resource_metadata="${BASE}/.well-known/oauth-protected-resource/api/mcp"`,
    );
  });

  it("describes the MCP as a resource protected by the ZumZum itself", async () => {
    turnLoginOn();
    const response = protectedResourceResponse(new Request(`${BASE}/.well-known/oauth-protected-resource/api/mcp`));
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      resource: `${BASE}/api/mcp`,
      authorization_servers: [BASE],
      bearer_methods_supported: ["header"],
      resource_name: "ZumZum",
    });
  });

  it("publishes the endpoints Claude needs, for public clients with S256 only", async () => {
    turnLoginOn();
    const response = authorizationServerResponse(new Request(`${BASE}/.well-known/oauth-authorization-server`));
    expect(await response.json()).toEqual({
      issuer: BASE,
      authorization_endpoint: `${BASE}/oauth/authorize`,
      token_endpoint: `${BASE}/api/oauth/token`,
      registration_endpoint: `${BASE}/api/oauth/register`,
      response_types_supported: ["code"],
      grant_types_supported: ["authorization_code"],
      code_challenge_methods_supported: ["S256"],
      token_endpoint_auth_methods_supported: ["none"],
    });
  });

  it("uses the configured public address, never the Host header", async () => {
    turnLoginOn();
    const response = authorizationServerResponse(
      new Request("http://interno:3000/.well-known/oauth-authorization-server", { headers: { host: "outro-site.exemplo", "x-forwarded-host": "outro-site.exemplo" } }),
    );
    expect(((await response.json()) as { issuer: string }).issuer).toBe(BASE);
  });

  it("registers a client over HTTP with a signed id", async () => {
    turnLoginOn();
    const response = await register(JSON.stringify({ client_name: "Claude", redirect_uris: [CLAUDE_CALLBACK] }));
    expect(response.status).toBe(201);
    const body = (await response.json()) as { client_id: string };
    expect(verifyClientId(body.client_id, oauthClientKey())).toEqual({ name: "Claude", redirectUris: [CLAUDE_CALLBACK] });
  });

  it("answers broken and oversized bodies without registering anything", async () => {
    turnLoginOn();
    const broken = await register("{");
    expect(broken.status).toBe(400);
    expect(((await broken.json()) as { error: string }).error).toBe("invalid_client_metadata");
    const oversized = await register(JSON.stringify({ redirect_uris: [CLAUDE_CALLBACK], filler: "x".repeat(20 * 1024) }));
    expect(oversized.status).toBe(413);
  });
});
