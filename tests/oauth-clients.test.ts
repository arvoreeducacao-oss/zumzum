import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appSessionKey } from "@/lib/app-session";
import { identifyRedirect, isAllowedRedirectUri, oauthClientKey, registerClient, signClientId, verifyClientId } from "@/lib/oauth/clients";

const NOW = 1_800_000_000_000;
const TOKEN_KEY = "k".repeat(44);
const key = oauthClientKey({ AVEIA_TOKEN_KEY: TOKEN_KEY }) as Buffer;
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";

describe("OAuth client key", () => {
  it("is off without AVEIA_TOKEN_KEY", () => {
    expect(oauthClientKey({})).toBeNull();
    expect(oauthClientKey({ AVEIA_TOKEN_KEY: "  " })).toBeNull();
  });

  it("derives a key of its own, apart from the app session key", () => {
    expect(key).toHaveLength(32);
    expect(key.equals(appSessionKey({ AVEIA_TOKEN_KEY: TOKEN_KEY }) as Buffer)).toBe(false);
  });
});

describe("redirect addresses", () => {
  it("accepts https anywhere and http on the loopback", () => {
    for (const uri of [
      CLAUDE_CALLBACK,
      "https://claude.com/api/mcp/auth_callback",
      "http://localhost:53682/callback",
      "http://127.0.0.1:8080/cb",
      "http://[::1]:9000/cb",
    ]) {
      expect(isAllowedRedirectUri(uri), uri).toBe(true);
    }
  });

  it("refuses plain http elsewhere, other schemes, fragments and credentials", () => {
    for (const uri of [
      "http://claude.ai/api/mcp/auth_callback",
      "javascript:alert(1)",
      "cursor://callback",
      "https://claude.ai/cb#x",
      "https://claude.ai/cb#",
      "https://user:pass@claude.ai/cb",
      "not a url",
      `https://claude.ai/${"a".repeat(600)}`,
    ]) {
      expect(isAllowedRedirectUri(uri), uri).toBe(false);
    }
  });
});

describe("dynamic client registration", () => {
  it("registers Claude as a public client and signs what it asked for", () => {
    const outcome = registerClient(
      {
        client_name: "Claude",
        redirect_uris: [CLAUDE_CALLBACK],
        grant_types: ["authorization_code", "refresh_token"],
        response_types: ["code"],
        token_endpoint_auth_method: "none",
      },
      key,
      NOW,
    );
    expect(outcome.status).toBe(201);
    expect(outcome.body).toMatchObject({
      client_name: "Claude",
      client_id_issued_at: NOW / 1000,
      redirect_uris: [CLAUDE_CALLBACK],
      grant_types: ["authorization_code"],
      response_types: ["code"],
      token_endpoint_auth_method: "none",
    });
    expect(verifyClientId(outcome.body.client_id as string, key)).toEqual({ name: "Claude", redirectUris: [CLAUDE_CALLBACK] });
  });

  it("answers a client that asks for a secret as a public client", () => {
    for (const method of ["client_secret_basic", "client_secret_post"]) {
      const outcome = registerClient({ redirect_uris: [CLAUDE_CALLBACK], token_endpoint_auth_method: method }, key, NOW);
      expect(outcome.status, method).toBe(201);
      expect(outcome.body.token_endpoint_auth_method, method).toBe("none");
      expect(outcome.body, method).not.toHaveProperty("client_secret");
    }
  });

  it("names the client after the redirect host when it sends no name, without control characters", () => {
    expect(registerClient({ redirect_uris: ["http://localhost:53682/callback"] }, key, NOW).body.client_name).toBe("localhost:53682");
    expect(registerClient({ client_name: "  Cla\u0000ude\n ", redirect_uris: [CLAUDE_CALLBACK] }, key, NOW).body.client_name).toBe("Claude");
    expect(registerClient({ client_name: "x".repeat(200), redirect_uris: [CLAUDE_CALLBACK] }, key, NOW).body.client_name).toHaveLength(80);
  });

  it("refuses metadata it cannot honor", () => {
    const cases: Array<[unknown, string]> = [
      [null, "invalid_client_metadata"],
      [[CLAUDE_CALLBACK], "invalid_client_metadata"],
      [{}, "invalid_redirect_uri"],
      [{ redirect_uris: [] }, "invalid_redirect_uri"],
      [{ redirect_uris: CLAUDE_CALLBACK }, "invalid_redirect_uri"],
      [{ redirect_uris: Array(6).fill(CLAUDE_CALLBACK) }, "invalid_redirect_uri"],
      [{ redirect_uris: [CLAUDE_CALLBACK, "http://claude.ai/cb"] }, "invalid_redirect_uri"],
      [{ redirect_uris: [CLAUDE_CALLBACK], grant_types: ["client_credentials"] }, "invalid_client_metadata"],
      [{ redirect_uris: [CLAUDE_CALLBACK], response_types: ["token"] }, "invalid_client_metadata"],
    ];
    for (const [metadata, error] of cases) {
      const outcome = registerClient(metadata, key, NOW);
      expect(outcome.status, JSON.stringify(metadata)).toBe(400);
      expect(outcome.body.error, JSON.stringify(metadata)).toBe(error);
    }
  });
});

describe("who the person is asked about", () => {
  it("calls the app Claude only when it returns to claude.ai or claude.com", () => {
    expect(identifyRedirect(CLAUDE_CALLBACK)).toEqual({ name: "Claude", subject: "O Claude", host: "claude.ai", isClaude: true });
    expect(identifyRedirect("https://claude.com/api/mcp/auth_callback")).toMatchObject({ name: "Claude", isClaude: true });
  });

  it("names any other app after the host it returns to, whatever name it registered", () => {
    expect(identifyRedirect("https://claude.ai.outro-site.exemplo/cb")).toEqual({
      name: "claude.ai.outro-site.exemplo",
      subject: "O app em claude.ai.outro-site.exemplo",
      host: "claude.ai.outro-site.exemplo",
      isClaude: false,
    });
    expect(identifyRedirect("http://localhost:53682/callback")).toEqual({
      name: "App neste computador",
      subject: "Um app neste computador",
      host: "localhost:53682",
      isClaude: false,
    });
  });
});

describe("signed client id", () => {
  const clientId = signClientId({ name: "Claude", redirectUris: [CLAUDE_CALLBACK] }, key);
  const [payload, signature] = clientId.split(".") as [string, string];

  it("refuses an id with a swapped redirect address", () => {
    const forged = Buffer.from(JSON.stringify({ n: "Claude", r: ["https://outro-site.exemplo/cb"] })).toString("base64url");
    expect(verifyClientId(`${forged}.${signature}`, key)).toBeNull();
  });

  it("refuses an id signed by another key, or with no key at all", () => {
    expect(verifyClientId(clientId, oauthClientKey({ AVEIA_TOKEN_KEY: "z".repeat(44) }))).toBeNull();
    expect(verifyClientId(clientId, null)).toBeNull();
  });

  it("refuses malformed ids", () => {
    for (const malformed of ["", payload, `${clientId}.x`, `${payload}.`, "a".repeat(5000)]) {
      expect(verifyClientId(malformed, key), malformed.slice(0, 20)).toBeNull();
    }
  });

  it("refuses a well signed payload with the wrong shape", () => {
    const wrongShape = Buffer.from(JSON.stringify({ n: 1, r: "x" })).toString("base64url");
    const signed = `${wrongShape}.${createHmac("sha256", key).update(wrongShape).digest("base64url")}`;
    expect(verifyClientId(signed, key)).toBeNull();
  });
});
