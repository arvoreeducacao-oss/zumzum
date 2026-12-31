import { createSign, generateKeyPairSync } from "node:crypto";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createMigratedTestDatabase, hasTestDatabase, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const { publicKey, privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PHONE_CLIENT = "phone.example.com";

function googleToken(claims: Record<string, unknown> = {}, key = privateKey): string {
  const now = Math.floor(Date.now() / 1000);
  const encode = (value: unknown) => Buffer.from(JSON.stringify(value)).toString("base64url");
  const content = `${encode({ alg: "RS256", kid: "k1" })}.${encode({
    iss: "https://accounts.google.com",
    aud: PHONE_CLIENT,
    iat: now,
    exp: now + 3600,
    email: "Lia@Exemplo.com",
    email_verified: true,
    hd: "exemplo.com",
    name: "Lia Prado",
    ...claims,
  })}`;
  return `${content}.${createSign("RSA-SHA256").update(content).sign(key).toString("base64url")}`;
}

async function signIn(credential: string, label?: string): Promise<Response> {
  const { POST } = await import("@/app/api/app/sign-in/route");
  return POST(
    new Request("http://aveia.test/api/app/sign-in", {
      method: "POST",
      headers: { "content-type": "application/json", "x-auth-request-email": "outra@exemplo.com" },
      body: JSON.stringify({ credential, label }),
    }),
  );
}

describe.skipIf(!hasTestDatabase)("the phone app signs in with a Google token", () => {
  let database: TestDatabase;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.GOOGLE_APP_CLIENT_IDS = `other.example.com, ${PHONE_CLIENT}`;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    vi.stubGlobal("fetch", async () => Response.json({ keys: [{ ...publicKey.export({ format: "jwk" }), kid: "k1" }] }));
  });

  afterEach(() => {
    process.env.GOOGLE_APP_CLIENT_IDS = `other.example.com, ${PHONE_CLIENT}`;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("gives the app a device token that opens the app routes as the person", async () => {
    const response = await signIn(googleToken(), "Galaxy de teste");
    expect(response.status).toBe(201);
    const { token, entry } = (await response.json()) as { token: string; entry: { label: string } };
    expect(entry.label).toBe("Galaxy de teste");
    const { GET } = await import("@/app/api/app/me/route");
    const me = await GET(new Request("http://aveia.test/api/app/me", { headers: { authorization: `Bearer ${token}` } }));
    expect(await me.json()).toMatchObject({ email: "lia@exemplo.com", name: "Lia Prado" });
  });

  it("refuses tokens that are not from the phone app, the company or now", async () => {
    const now = Math.floor(Date.now() / 1000);
    const stranger = generateKeyPairSync("rsa", { modulusLength: 2048 }).privateKey;
    const refused = [
      googleToken({ aud: "web.example.com" }),
      googleToken({ iss: "https://evil.example.com" }),
      googleToken({ iat: now - 601 }),
      googleToken({ iat: undefined }),
      googleToken({ iat: now + 600, exp: now + 4200 }),
      googleToken({ iat: now - 300, exp: now - 120 }),
      googleToken({ email: "lia@outra.com", hd: "outra.com" }),
      googleToken({ hd: undefined }),
      googleToken({ email_verified: false }),
      googleToken({}, stranger),
      "not-a-token",
    ];
    for (const credential of refused) expect((await signIn(credential)).status).toBe(401);
  });

  it("stays off until the clients of the app are configured", async () => {
    process.env.GOOGLE_APP_CLIENT_IDS = "";
    expect((await signIn(googleToken())).status).toBe(404);
  });
});
