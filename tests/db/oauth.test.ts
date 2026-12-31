import { createHash } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { oauthClientKey, signClientId } from "@/lib/oauth/clients";
import { exchangeAuthorizationCode, issueAuthorizationCode, parseAuthorizationRequest } from "@/lib/oauth/codes";
import { handleAuthorizationDecision, handleTokenRequest } from "@/lib/oauth/http";
import { listDevices } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const BASE = "https://aveia.exemplo.com";
const RESOURCE = `${BASE}/api/mcp`;
const CLAUDE_CALLBACK = "https://claude.ai/api/mcp/auth_callback";
const VERIFIER = "v".repeat(64);
const CHALLENGE = createHash("sha256").update(VERIFIER).digest("base64url");
const NOW = Date.parse("2026-11-04T15:00:00.000Z");

describe.skipIf(!hasTestDatabase)("assistant login", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let key: Buffer;
  let clientId: string;
  const previousEnv = { ...process.env };

  const authorizeParams = (overrides: Record<string, string> = {}) =>
    new URLSearchParams({
      response_type: "code",
      client_id: clientId,
      redirect_uri: CLAUDE_CALLBACK,
      code_challenge: CHALLENGE,
      code_challenge_method: "S256",
      state: "xyz",
      ...overrides,
    });

  const tokenParams = (code: string, overrides: Record<string, string> = {}) =>
    new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: CLAUDE_CALLBACK, client_id: clientId, code_verifier: VERIFIER, ...overrides });

  const issue = async (nowMillis: number = NOW) => {
    const request = parseAuthorizationRequest(authorizeParams(), key, RESOURCE);
    if (!request) throw new Error("pedido de teste inválido");
    return issueAuthorizationCode(database.pool, lia.id, request, nowMillis);
  };

  const callMcp = async (token: string) => {
    const { POST } = await import("@/app/api/mcp/route");
    return POST(
      new Request(RESOURCE, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
      }),
    );
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_TOKEN_KEY = "k".repeat(44);
    process.env.AVEIA_PUBLIC_URL = BASE;
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    key = oauthClientKey() as Buffer;
    clientId = signClientId({ name: "Claude", redirectUris: [CLAUDE_CALLBACK] }, key);
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("trades a code for a key that opens the MCP and shows up as a login connection", async () => {
    const code = await issue();
    const outcome = await exchangeAuthorizationCode(database.pool, tokenParams(code), key, RESOURCE, NOW + 1000);
    expect(outcome.status).toBe(200);
    expect(outcome.body).toMatchObject({ token_type: "Bearer" });
    expect(outcome.body).not.toHaveProperty("refresh_token");
    expect((await callMcp(outcome.body.access_token as string)).status).toBe(200);
    const devices = await listDevices(database.pool, lia.id, "mcp");
    expect(devices.some((device) => device.label === "Claude" && device.oauthClient === "Claude · claude.ai")).toBe(true);
  });

  it("names the key after the return host, even when the app registered itself as Claude", async () => {
    const lookalike = signClientId({ name: "Claude", redirectUris: ["https://outro-site.exemplo/cb"] }, key);
    const request = parseAuthorizationRequest(
      authorizeParams({ client_id: lookalike, redirect_uri: "https://outro-site.exemplo/cb" }),
      key,
      RESOURCE,
    );
    if (!request) throw new Error("pedido de teste inválido");
    const code = await issueAuthorizationCode(database.pool, lia.id, request, NOW);
    const outcome = await exchangeAuthorizationCode(
      database.pool,
      tokenParams(code, { client_id: lookalike, redirect_uri: "https://outro-site.exemplo/cb" }),
      key,
      RESOURCE,
      NOW + 1000,
    );
    expect(outcome.status).toBe(200);
    const devices = await listDevices(database.pool, lia.id, "mcp");
    expect(devices.some((device) => device.label === "outro-site.exemplo" && device.oauthClient === "outro-site.exemplo")).toBe(true);
    expect(devices.some((device) => device.label === "Claude" && device.oauthClient?.includes("outro-site"))).toBe(false);
  });

  it("lets each code be used once", async () => {
    const code = await issue();
    expect((await exchangeAuthorizationCode(database.pool, tokenParams(code), key, RESOURCE, NOW + 1000)).status).toBe(200);
    const again = await exchangeAuthorizationCode(database.pool, tokenParams(code), key, RESOURCE, NOW + 2000);
    expect(again).toMatchObject({ status: 400, body: { error: "invalid_grant" } });
  });

  it("refuses an expired code, a wrong verifier, another redirect and another app", async () => {
    const otherClient = signClientId({ name: "Outro app", redirectUris: [CLAUDE_CALLBACK] }, key);
    const cases: Array<[string, (code: string) => Promise<{ status: number; body: Record<string, unknown> }>]> = [
      ["expired", (code) => exchangeAuthorizationCode(database.pool, tokenParams(code), key, RESOURCE, NOW + 61_000)],
      ["verifier", (code) => exchangeAuthorizationCode(database.pool, tokenParams(code, { code_verifier: "w".repeat(64) }), key, RESOURCE, NOW + 1000)],
      ["redirect", (code) => exchangeAuthorizationCode(database.pool, tokenParams(code, { redirect_uri: "http://localhost:1/cb" }), key, RESOURCE, NOW + 1000)],
      ["client", (code) => exchangeAuthorizationCode(database.pool, tokenParams(code, { client_id: otherClient }), key, RESOURCE, NOW + 1000)],
    ];
    for (const [name, attempt] of cases) {
      const outcome = await attempt(await issue());
      expect(outcome.status, name).toBe(400);
      expect(outcome.body.error, name).toBe("invalid_grant");
    }
  });

  it("answers the token route as a form and refuses JSON", async () => {
    const code = await issue(Date.now());
    const asJson = await handleTokenRequest(
      new Request(`${BASE}/api/oauth/token`, { method: "POST", headers: { "content-type": "application/json" }, body: "{}" }),
    );
    expect(asJson.status).toBe(400);
    const asForm = await handleTokenRequest(
      new Request(`${BASE}/api/oauth/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: tokenParams(code, { resource: RESOURCE }).toString(),
      }),
    );
    expect(asForm.status).toBe(200);
    expect(asForm.headers.get("cache-control")).toBe("no-store");
  });

  const decide = (decision: string, overrides: Record<string, string> = {}) =>
    handleAuthorizationDecision(
      new Request(`${BASE}/oauth/authorize/decision`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-auth-request-email": lia.email,
          origin: BASE,
          host: "aveia.exemplo.com",
          "sec-fetch-site": "same-origin",
        },
        body: new URLSearchParams({ ...Object.fromEntries(authorizeParams(overrides)), decision }).toString(),
      }),
      { params: Promise.resolve({}) },
    );

  it("sends the person back to the app with a code after Permitir", async () => {
    const response = await decide("allow");
    expect(response.status).toBe(303);
    const location = new URL(response.headers.get("location") as string);
    expect(`${location.origin}${location.pathname}`).toBe(CLAUDE_CALLBACK);
    expect(location.searchParams.get("state")).toBe("xyz");
    const code = location.searchParams.get("code") as string;
    expect((await exchangeAuthorizationCode(database.pool, tokenParams(code), key, RESOURCE, Date.now())).status).toBe(200);
  });

  it("sends the person back with access_denied after Agora não", async () => {
    const response = await decide("deny");
    const location = new URL(response.headers.get("location") as string);
    expect(location.searchParams.get("error")).toBe("access_denied");
    expect(location.searchParams.has("code")).toBe(false);
  });

  it("never redirects a tampered form to an address the app did not register", async () => {
    const response = await decide("allow", { redirect_uri: "https://outro-site.exemplo/cb" });
    expect(response.status).toBe(303);
    expect(response.headers.get("location")).toBe(`${BASE}/oauth/authorize`);
  });

  it("refuses a decision posted from another site", async () => {
    const response = await handleAuthorizationDecision(
      new Request(`${BASE}/oauth/authorize/decision`, {
        method: "POST",
        headers: {
          "content-type": "application/x-www-form-urlencoded",
          "x-auth-request-email": lia.email,
          origin: "https://outro-site.exemplo",
          host: "aveia.exemplo.com",
          "sec-fetch-site": "cross-site",
        },
        body: new URLSearchParams({ ...Object.fromEntries(authorizeParams()), decision: "allow" }).toString(),
      }),
      { params: Promise.resolve({}) },
    );
    expect(response.status).toBe(403);
  });
});
