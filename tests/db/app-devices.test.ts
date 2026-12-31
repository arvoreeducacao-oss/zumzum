import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { generateDeviceToken, hashDeviceToken } from "@/lib/identity";
import { SHORTCUT_TOKEN_LABEL } from "@/lib/phone-recording";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Device = { id: string; kind: string; label: string; createdAt: string; lastUsedAt: string | null; current: boolean };
type Token = { id: string; token: string };

const BASE = "http://aveia.test";

const MODULES = {
  devices: () => import("@/app/api/app/keys/devices/route"),
  current: () => import("@/app/api/app/keys/devices/current/route"),
  device: () => import("@/app/api/app/keys/devices/[id]/route"),
  links: () => import("@/app/api/app/keys/links/route"),
  me: () => import("@/app/api/app/me/route"),
  webTeams: () => import("@/app/api/web/e2e/teams/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, options: { body?: unknown; id?: string } = {}): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler | undefined;
  if (!handler) throw new Error(`${name} does not export ${method}`);
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return handler(new Request(`${BASE}/api/app/keys/devices`, init), { params: Promise.resolve<Record<string, string>>(options.id ? { id: options.id } : {}) });
}

async function fromBrowser(person: Person, token: string): Promise<Response> {
  const handler = ((await MODULES.webTeams()) as Record<string, unknown>).GET as Handler;
  const headers = { "x-auth-request-email": person.email, origin: BASE, host: "aveia.test", "sec-fetch-site": "same-origin", "x-zumzum-browser": token };
  return handler(new Request(`${BASE}/api/web/e2e/teams`, { headers }), { params: Promise.resolve({}) });
}

async function devicesOf(token: string): Promise<Device[]> {
  const response = await call("devices", "GET", token);
  expect(response.status).toBe(200);
  return ((await response.json()) as { devices: Device[] }).devices;
}

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: string }).error;
}

describe.skipIf(!hasTestDatabase)("the computer lists and unlinks the devices that open the account's meetings", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const previousEnv = { ...process.env };

  async function app(person: Person, label: string, used = true): Promise<Token> {
    const created = await createDeviceToken(database.pool, person.id, label, "app");
    if (used) await database.pool.query("UPDATE device_tokens SET last_used_at = now() - interval '1 hour' WHERE id = $1", [created.device.id]);
    return { id: created.device.id, token: created.token };
  }

  async function browser(person: Person, label: string, claimed = true): Promise<Token> {
    const token = generateDeviceToken("web");
    const inserted = await database.pool.query<{ id: string }>(
      `INSERT INTO device_tokens (user_id, token_hash, label, kind, last_used_at) VALUES ($1, $2, $3, 'web', $4) RETURNING id`,
      [person.id, hashDeviceToken(token), label, claimed ? new Date(Date.now() - 120_000) : null],
    );
    return { id: inserted.rows[0]!.id, token };
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [lia.id, randomBytes(64), randomBytes(64)]);
  });

  beforeEach(async () => {
    process.env.AVEIA_E2E = "on";
    await database.pool.query("DELETE FROM device_link_requests");
    await database.pool.query("DELETE FROM device_tokens");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("stays hidden while end-to-end is off for the account", async () => {
    const here = await app(lia, "Mac da Lia");
    const other = await app(lia, "PC do escritório");
    process.env.AVEIA_E2E = "off";
    expect((await call("devices", "GET", here.token)).status).toBe(404);
    expect((await call("current", "PUT", here.token, { body: { label: "Mac" } })).status).toBe(404);
    expect((await call("device", "DELETE", here.token, { id: other.id })).status).toBe(404);
  });

  it("lists this computer first, then the other computers and the browsers in use", async () => {
    const here = await app(lia, "App em Linux x86_64");
    const mac = await app(lia, "Mac da Lia");
    await database.pool.query("UPDATE device_tokens SET last_used_at = now() - interval '3 days' WHERE id = $1", [mac.id]);
    const chrome = await browser(lia, "Chrome no Mac");
    await app(lia, "App em MacIntel", false);
    await app(lia, SHORTCUT_TOKEN_LABEL);
    await browser(lia, "Firefox no Linux", false);
    const revoked = await app(lia, "PC antigo");
    await database.pool.query("UPDATE device_tokens SET revoked_at = now() WHERE id = $1", [revoked.id]);
    await createDeviceToken(database.pool, lia.id, "Chrome da Lia", "extension");
    await app(caio, "Mac do Caio");
    const listed = await devicesOf(here.token);
    expect(listed.map((device) => [device.label, device.kind, device.current])).toEqual([
      ["Computador com Linux", "app", true],
      ["Mac da Lia", "app", false],
      ["Chrome no Mac", "web", false],
    ]);
    expect(listed[2]).toMatchObject({ id: chrome.id, lastUsedAt: expect.any(String), createdAt: expect.any(String) });
  });

  it("lets the computer name itself and nothing else", async () => {
    const here = await app(lia, "App em Linux x86_64");
    const shortcut = await app(lia, SHORTCUT_TOKEN_LABEL);
    expect((await call("current", "PUT", here.token, { body: { label: "  notebook-lia\u0000 · Linux " } })).status).toBe(200);
    expect((await devicesOf(here.token))[0]!.label).toBe("notebook-lia · Linux");
    expect((await call("current", "PUT", here.token, { body: {} })).status).toBe(400);
    expect((await call("current", "PUT", shortcut.token, { body: { label: "Mac" } })).status).toBe(200);
    const label = await database.pool.query<{ label: string }>("SELECT label FROM device_tokens WHERE id = $1", [shortcut.id]);
    expect(label.rows[0]!.label).toBe(SHORTCUT_TOKEN_LABEL);
  });

  it("unlinks a browser so it stops opening the meetings", async () => {
    const here = await app(lia, "Mac da Lia");
    const chrome = await browser(lia, "Chrome no Linux");
    expect((await fromBrowser(lia, chrome.token)).status).toBe(200);
    expect((await call("device", "DELETE", here.token, { id: chrome.id })).status).toBe(200);
    const after = await fromBrowser(lia, chrome.token);
    expect(after.status).toBe(403);
    expect(await errorOf(after)).toBe("browser-unlinked");
    expect((await devicesOf(here.token)).map((device) => device.id)).toEqual([here.id]);
    expect((await call("device", "DELETE", here.token, { id: chrome.id })).status).toBe(404);
  });

  it("unlinks another computer, drops its request and tells it that it was unlinked", async () => {
    const here = await app(lia, "Mac da Lia");
    const other = await app(lia, "PC do escritório");
    const offer = { ephemeralPublic: randomBytes(32).toString("base64url"), commitment: randomBytes(32).toString("base64url"), label: "PC do escritório" };
    expect((await call("links", "POST", other.token, { body: offer })).status).toBe(201);
    expect((await call("device", "DELETE", here.token, { id: other.id })).status).toBe(200);
    expect(await database.pool.query("SELECT 1 FROM device_link_requests").then((result) => result.rows)).toHaveLength(0);
    for (const name of ["links", "me"] as const) {
      const refused = await call(name, "GET", other.token);
      expect(refused.status).toBe(401);
      expect(await errorOf(refused)).toBe("device-unlinked");
    }
    const unknown = await call("me", "GET", generateDeviceToken("app"));
    expect(unknown.status).toBe(401);
    expect(await errorOf(unknown)).toBe("unauthenticated");
    expect((await call("me", "GET", here.token)).status).toBe(200);
  });

  it("never unlinks this computer, another account's device or a device of another kind", async () => {
    const here = await app(lia, "Mac da Lia");
    const caioMac = await app(caio, "Mac do Caio");
    const extension = await createDeviceToken(database.pool, lia.id, "Chrome da Lia", "extension");
    const shortcut = await app(lia, SHORTCUT_TOKEN_LABEL);
    const itself = await call("device", "DELETE", here.token, { id: here.id });
    expect(itself.status).toBe(409);
    expect(await errorOf(itself)).toBe("current-device");
    for (const id of [caioMac.id, extension.device.id, shortcut.id, "nada"]) {
      expect((await call("device", "DELETE", here.token, { id })).status).toBe(404);
    }
    const alive = await database.pool.query("SELECT 1 FROM device_tokens WHERE revoked_at IS NULL");
    expect(alive.rows).toHaveLength(4);
  });
});
