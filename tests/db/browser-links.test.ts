import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deleteStalePendingBrowsers } from "@/lib/browser-devices";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type LinkView = { id: string; label: string; mine: boolean; requesterKind: string; approverNonce: string | null; requesterNonce: string | null; approved: boolean };
type Start = { link: LinkView; browser: { id: string; token: string } };
type Browser = { id: string; label: string; current: boolean };

const BASE = "http://aveia.test";

const WEB = {
  links: () => import("@/app/api/web/keys/links/route"),
  link: () => import("@/app/api/web/keys/links/[id]/route"),
  reveal: () => import("@/app/api/web/keys/links/[id]/reveal/route"),
  claim: () => import("@/app/api/web/keys/links/[id]/claim/route"),
  browsers: () => import("@/app/api/web/browsers/route"),
  browser: () => import("@/app/api/web/browsers/[id]/route"),
  key: () => import("@/app/api/web/keys/route"),
  teams: () => import("@/app/api/web/e2e/teams/route"),
  meetings: () => import("@/app/api/web/e2e/meetings/route"),
} as const;

const APP = {
  links: () => import("@/app/api/app/keys/links/route"),
  answer: () => import("@/app/api/app/keys/links/[id]/answer/route"),
  approval: () => import("@/app/api/app/keys/links/[id]/approval/route"),
} as const;

async function handlerOf(loader: () => Promise<unknown>, method: string): Promise<Handler> {
  const handler = ((await loader()) as Record<string, unknown>)[method] as Handler | undefined;
  if (!handler) throw new Error(`missing ${method}`);
  return handler;
}

async function web(name: keyof typeof WEB, method: string, person: Person, options: { browser?: string; body?: unknown; id?: string; query?: string } = {}): Promise<Response> {
  const headers: Record<string, string> = { "x-auth-request-email": person.email, "content-type": "application/json", origin: BASE, host: "aveia.test", "sec-fetch-site": "same-origin" };
  if (options.browser) headers["x-zumzum-browser"] = options.browser;
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return (await handlerOf(WEB[name], method))(new Request(`${BASE}/api/web${options.query ?? ""}`, init), { params: Promise.resolve<Record<string, string>>(options.id ? { id: options.id } : {}) });
}

async function app(name: keyof typeof APP, method: string, token: string, options: { body?: unknown; id?: string } = {}): Promise<Response> {
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return (await handlerOf(APP[name], method))(new Request(`${BASE}/api/app/keys/links`, init), { params: Promise.resolve<Record<string, string>>(options.id ? { id: options.id } : {}) });
}

function bytes(size: number): string {
  return randomBytes(size).toString("base64url");
}

function offer(label = "Chrome no Linux"): Record<string, unknown> {
  return { ephemeralPublic: bytes(32), commitment: bytes(32), label };
}

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: string }).error;
}

async function start(person: Person, label?: string): Promise<Start> {
  const response = await web("links", "POST", person, { body: offer(label) });
  expect(response.status).toBe(201);
  return (await response.json()) as Start;
}

describe.skipIf(!hasTestDatabase)("a browser asks for the account key and the computer approves it", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let rui: Person;
  let computer = "";
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    rui = await insertUser(database.pool, "rui.lopes@exemplo.com", "Rui Lopes");
    computer = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    for (const person of [lia, caio]) {
      await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [person.id, randomBytes(64), randomBytes(64)]);
    }
  });

  beforeEach(async () => {
    process.env.AVEIA_E2E = "on";
    await database.pool.query("DELETE FROM device_link_requests");
    await database.pool.query("DELETE FROM device_tokens WHERE kind = 'web'");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("hides every browser route while end-to-end is off for the account", async () => {
    process.env.AVEIA_E2E = "off";
    expect((await web("links", "POST", lia, { body: offer() })).status).toBe(404);
    expect((await web("browsers", "GET", lia)).status).toBe(404);
    expect((await web("key", "GET", lia)).status).toBe(404);
    expect((await web("teams", "GET", lia, { browser: `aveia_web_${bytes(32)}` })).status).toBe(404);
  });

  it("needs the Google session and a key on the account", async () => {
    const anonymous = await (await handlerOf(WEB.links, "POST"))(new Request(`${BASE}/api/web/keys/links`, { method: "POST", body: JSON.stringify(offer()) }), { params: Promise.resolve({}) });
    expect(anonymous.status).toBe(401);
    const refused = await web("links", "POST", rui, { body: offer() });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("no-key");
    expect(await database.pool.query("SELECT 1 FROM device_tokens WHERE kind = 'web'").then((result) => result.rows)).toHaveLength(0);
  });

  it("carries the browser request to the computer and lists the browser once it holds the key", async () => {
    const started = await start(lia);
    expect(started.browser.token).toMatch(/^aveia_web_[A-Za-z0-9_-]{43}$/);
    expect(started.link).toMatchObject({ label: "Chrome no Linux", mine: true, requesterKind: "web", approved: false });
    const token = started.browser.token;
    expect((await web("links", "GET", lia)).status).toBe(403);
    expect((await web("links", "GET", caio, { browser: token })).status).toBe(403);
    const seen = (await (await app("links", "GET", computer)).json()) as { link: LinkView };
    expect(seen.link).toMatchObject({ id: started.link.id, label: "Chrome no Linux", mine: false, requesterKind: "web" });
    const approverNonce = bytes(32);
    expect((await app("answer", "PUT", computer, { id: started.link.id, body: { nonce: approverNonce } })).status).toBe(200);
    const mine = (await (await web("links", "GET", lia, { browser: token })).json()) as { link: LinkView };
    expect(mine.link.approverNonce).toBe(approverNonce);
    expect((await web("reveal", "PUT", lia, { browser: token, id: started.link.id, body: { nonce: bytes(32) } })).status).toBe(200);
    expect((await web("teams", "GET", lia, { browser: token })).status).toBe(403);
    expect(await (await web("browsers", "GET", lia, { browser: token })).json()).toEqual({ browsers: [] });
    const sealed = bytes(112);
    const signature = bytes(64);
    expect((await app("approval", "PUT", computer, { id: started.link.id, body: { sealed, signature } })).status).toBe(200);
    const claimed = await web("claim", "POST", lia, { browser: token, id: started.link.id });
    expect(claimed.status).toBe(200);
    expect(claimed.headers.get("cache-control")).toBe("no-store");
    expect(await claimed.json()).toEqual({ sealed, signature });
    expect((await web("teams", "GET", lia, { browser: token })).status).toBe(200);
    expect((await web("meetings", "GET", lia, { browser: token, query: "/e2e/meetings?ids=missing-meeting" })).status).toBe(200);
    expect((await web("teams", "GET", lia)).status).toBe(403);
    expect((await web("teams", "GET", caio, { browser: token })).status).toBe(403);
    const listed = (await (await web("browsers", "GET", lia, { browser: token })).json()) as { browsers: Browser[] };
    expect(listed.browsers).toEqual([expect.objectContaining({ id: started.browser.id, label: "Chrome no Linux", current: true })]);
    const elsewhere = (await (await web("browsers", "GET", lia)).json()) as { browsers: Browser[] };
    expect(elsewhere.browsers[0]!.current).toBe(false);
    expect((await web("browser", "DELETE", caio, { id: started.browser.id })).status).toBe(404);
    expect((await web("browser", "DELETE", lia, { id: started.browser.id })).status).toBe(200);
    const after = await web("teams", "GET", lia, { browser: token });
    expect(after.status).toBe(403);
    expect(await errorOf(after)).toBe("browser-unlinked");
    expect(await (await web("browsers", "GET", lia)).json()).toEqual({ browsers: [] });
    expect((await web("browser", "DELETE", lia, { id: started.browser.id })).status).toBe(404);
  });

  it("lets a browser that lost its request ask again and forgets the abandoned one", async () => {
    const first = await start(lia);
    const second = await start(lia, "Firefox no Mac");
    expect(second.link.id).not.toBe(first.link.id);
    expect((await web("links", "GET", lia, { browser: first.browser.token })).status).toBe(403);
    const seen = (await (await app("links", "GET", computer)).json()) as { link: LinkView };
    expect(seen.link).toMatchObject({ id: second.link.id, label: "Firefox no Mac" });
    const pending = await database.pool.query("SELECT id FROM device_tokens WHERE kind = 'web'");
    expect(pending.rows).toEqual([{ id: second.browser.id }]);
  });

  it("stops after five requests in a row", async () => {
    for (let attempt = 0; attempt < 5; attempt += 1) await start(lia);
    const blocked = await web("links", "POST", lia, { body: offer() });
    expect(blocked.status).toBe(429);
  });

  it("does not take over a request a computer opened", async () => {
    const newer = (await createDeviceToken(database.pool, lia.id, "Notebook novo", "app")).token;
    expect((await app("links", "POST", newer, { body: offer("Notebook novo") })).status).toBe(201);
    const blocked = await web("links", "POST", lia, { body: offer() });
    expect(blocked.status).toBe(409);
    expect(await errorOf(blocked)).toBe("link-open");
    expect(await database.pool.query("SELECT 1 FROM device_tokens WHERE kind = 'web'").then((result) => result.rows)).toHaveLength(0);
  });

  it("drops the pending browser when the browser cancels and when it goes stale", async () => {
    const cancelled = await start(lia);
    expect((await web("link", "DELETE", lia, { browser: cancelled.browser.token, id: cancelled.link.id })).status).toBe(200);
    expect((await web("links", "GET", lia, { browser: cancelled.browser.token })).status).toBe(403);
    expect((await (await app("links", "GET", computer)).json()) as { link: LinkView | null }).toEqual({ link: null });
    const stale = await start(lia);
    await database.pool.query("UPDATE device_tokens SET created_at = now() - interval '2 hours' WHERE id = $1", [stale.browser.id]);
    expect(await deleteStalePendingBrowsers(database.pool)).toBe(1);
    expect((await (await app("links", "GET", computer)).json()) as { link: LinkView | null }).toEqual({ link: null });
  });

  it("reads the account key with the session alone", async () => {
    const response = await web("key", "GET", lia);
    expect(response.status).toBe(200);
    expect(((await response.json()) as { key: { version: number } }).key.version).toBe(1);
  });
});
