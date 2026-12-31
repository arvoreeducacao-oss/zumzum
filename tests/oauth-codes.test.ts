import { createHash } from "node:crypto";
import { describe, expect, it } from "vitest";
import { oauthClientKey, signClientId } from "@/lib/oauth/clients";
import { describeOAuthClient, matchesCodeChallenge, parseAuthorizationRequest, redirectWith } from "@/lib/oauth/codes";

const key = oauthClientKey({ AVEIA_TOKEN_KEY: "k".repeat(44) }) as Buffer;
const RESOURCE = "https://aveia.exemplo.com/api/mcp";
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const client = { name: "Claude", redirectUris: [CLAUDE_CALLBACK] };
const VERIFIER = "v".repeat(64);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");

function authorizeParams(overrides: Record<string, string | null> = {}): URLSearchParams {
  const base: Record<string, string | null> = {
    response_type: "code",
    client_id: signClientId(client, key),
    redirect_uri: CLAUDE_CALLBACK,
    code_challenge: CHALLENGE,
    code_challenge_method: "S256",
    state: "xyz",
    resource: RESOURCE,
    ...overrides,
  };
  const params = new URLSearchParams();
  for (const [name, value] of Object.entries(base)) {
    if (value !== null) params.set(name, value);
  }
  return params;
}

describe("authorization request", () => {
  it("accepts what Claude sends", () => {
    expect(parseAuthorizationRequest(authorizeParams(), key, RESOURCE)).toMatchObject({
      client,
      redirectUri: CLAUDE_CALLBACK,
      codeChallenge: CHALLENGE,
      state: "xyz",
      resource: RESOURCE,
    });
  });

  it("accepts a request without state or resource", () => {
    expect(parseAuthorizationRequest(authorizeParams({ state: null, resource: null }), key, RESOURCE)).toMatchObject({ state: null, resource: null });
  });

  it("refuses anything that does not match the registration or the PKCE rules", () => {
    const cases: Array<[string, Record<string, string | null>]> = [
      ["token flow", { response_type: "token" }],
      ["no client", { client_id: null }],
      ["forged client", { client_id: "x.y" }],
      ["unregistered redirect", { redirect_uri: "https://outro-site.exemplo/cb" }],
      ["no redirect", { redirect_uri: null }],
      ["no challenge", { code_challenge: null }],
      ["plain challenge", { code_challenge_method: "plain" }],
      ["short challenge", { code_challenge: "abc" }],
      ["other resource", { resource: "https://zumzum.northwind.example/api/mcp" }],
      ["huge state", { state: "s".repeat(2000) }],
    ];
    for (const [name, overrides] of cases) {
      expect(parseAuthorizationRequest(authorizeParams(overrides), key, RESOURCE), name).toBeNull();
    }
  });

  it("refuses every request while the login is off", () => {
    expect(parseAuthorizationRequest(authorizeParams(), null, RESOURCE)).toBeNull();
  });
});

describe("PKCE", () => {
  it("matches the S256 challenge of the verifier", () => {
    expect(matchesCodeChallenge(VERIFIER, CHALLENGE)).toBe(true);
  });

  it("refuses another verifier, a short one or one with forbidden characters", () => {
    expect(matchesCodeChallenge("w".repeat(64), CHALLENGE)).toBe(false);
    expect(matchesCodeChallenge("v".repeat(42), CHALLENGE)).toBe(false);
    expect(matchesCodeChallenge(`${"v".repeat(60)} +/=`, CHALLENGE)).toBe(false);
  });
});

describe("redirect back to the app", () => {
  it("keeps the registered query and adds the answer", () => {
    expect(redirectWith("http://localhost:53682/callback?x=1", { code: "abc", state: null })).toBe("http://localhost:53682/callback?x=1&code=abc");
    expect(redirectWith(CLAUDE_CALLBACK, { error: "access_denied", state: "a b" })).toBe(`${CLAUDE_CALLBACK}?error=access_denied&state=a+b`);
  });

  it("names the connection after the host it returns to", () => {
    expect(describeOAuthClient(CLAUDE_CALLBACK)).toBe("Claude · claude.ai");
    expect(describeOAuthClient("http://localhost:53682/callback")).toBe("App neste computador · localhost:53682");
    expect(describeOAuthClient("https://outro-site.exemplo/cb")).toBe("outro-site.exemplo");
  });
});
