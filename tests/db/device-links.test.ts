import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { deleteExpiredLinks } from "@/lib/device-links";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type LinkView = {
  id: string;
  label: string;
  mine: boolean;
  requesterKind: string;
  ephemeralPublic: string;
  commitment: string;
  approverNonce: string | null;
  requesterNonce: string | null;
  approved: boolean;
  attemptsLeft: number;
  expiresAt: string;
};

const BASE = "http://aveia.test";

const MODULES = {
  links: () => import("@/app/api/app/keys/links/route"),
  link: () => import("@/app/api/app/keys/links/[id]/route"),
  answer: () => import("@/app/api/app/keys/links/[id]/answer/route"),
  reveal: () => import("@/app/api/app/keys/links/[id]/reveal/route"),
  miss: () => import("@/app/api/app/keys/links/[id]/miss/route"),
  approval: () => import("@/app/api/app/keys/links/[id]/approval/route"),
  claim: () => import("@/app/api/app/keys/links/[id]/claim/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, options: { body?: unknown; id?: string } = {}): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler | undefined;
  if (!handler) throw new Error(`${name} does not export ${method}`);
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return handler(new Request(`${BASE}/api/app/keys/links`, init), { params: Promise.resolve<Record<string, string>>(options.id ? { id: options.id } : {}) });
}

function bytes(size: number): string {
  return randomBytes(size).toString("base64url");
}

function offer(label = "Notebook novo · Linux"): Record<string, unknown> {
  return { ephemeralPublic: bytes(32), commitment: bytes(32), label };
}

async function linkOf(response: Response, status = 200): Promise<LinkView> {
  expect(response.status).toBe(status);
  return ((await response.json()) as { link: LinkView }).link;
}

async function current(token: string): Promise<LinkView | null> {
  const response = await call("links", "GET", token);
  expect(response.status).toBe(200);
  return ((await response.json()) as { link: LinkView | null }).link;
}

async function errorOf(response: Response): Promise<string> {
  return ((await response.json()) as { error: string }).error;
}

describe.skipIf(!hasTestDatabase)("a new computer receives the account key by approval from another one", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const tokens = { newer: "", older: "", spare: "", extension: "", caio: "", rui: "" };
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    const rui = await insertUser(database.pool, "rui.lopes@exemplo.com", "Rui Lopes");
    tokens.newer = (await createDeviceToken(database.pool, lia.id, "Notebook novo", "app")).token;
    tokens.older = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.spare = (await createDeviceToken(database.pool, lia.id, "PC do escritório", "app")).token;
    tokens.extension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia", "extension")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.rui = (await createDeviceToken(database.pool, rui.id, "PC do Rui", "app")).token;
    for (const person of [lia, caio]) {
      await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [person.id, randomBytes(64), randomBytes(64)]);
    }
  });

  beforeEach(async () => {
    process.env.AVEIA_E2E = "on";
    await database.pool.query("DELETE FROM device_link_requests");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("hides every route while end-to-end is off for the account", async () => {
    process.env.AVEIA_E2E = "off";
    expect((await call("links", "GET", tokens.older)).status).toBe(404);
    expect((await call("links", "POST", tokens.newer, { body: offer() })).status).toBe(404);
    expect((await call("link", "DELETE", tokens.older, { id: "6f1d2c1e-8f3a-4a57-9c55-2b0f2d0c7a11" })).status).toBe(404);
    process.env.AVEIA_E2E_EMAILS = "lia.moreira@exemplo.com";
    try {
      expect((await call("links", "GET", tokens.older)).status).toBe(200);
      expect((await call("links", "GET", tokens.caio)).status).toBe(404);
    } finally {
      delete process.env.AVEIA_E2E_EMAILS;
    }
  });

  it("answers only to an app token", async () => {
    expect((await call("links", "GET", tokens.extension)).status).toBe(401);
    expect((await call("links", "POST", "nada", { body: offer() })).status).toBe(401);
  });

  it("needs a key on the account and well formed fields", async () => {
    const refused = await call("links", "POST", tokens.rui, { body: offer() });
    expect(refused.status).toBe(409);
    expect(await errorOf(refused)).toBe("no-key");
    expect((await call("links", "POST", tokens.newer, { body: { ...offer(), ephemeralPublic: bytes(31) } })).status).toBe(400);
    expect((await call("links", "POST", tokens.newer, { body: { ...offer(), commitment: "+/==" } })).status).toBe(400);
    expect((await call("links", "POST", tokens.newer, { body: { ...offer(), label: 42 } })).status).toBe(400);
  });

  it("carries the request from the new computer to the old one and hands the sealed key over once", async () => {
    const sent = offer("  Notebook\u0000 novo‮ · Linux  ");
    const created = await linkOf(await call("links", "POST", tokens.newer, { body: sent }), 201);
    expect(created).toMatchObject({ label: "Notebook novo · Linux", mine: true, requesterKind: "app", approverNonce: null, requesterNonce: null, approved: false, attemptsLeft: 3 });
    const minutes = (Date.parse(created.expiresAt) - Date.now()) / 60_000;
    expect(minutes).toBeGreaterThan(9);
    expect(minutes).toBeLessThanOrEqual(10);
    const seen = await current(tokens.older);
    expect(seen).toMatchObject({ id: created.id, mine: false, requesterKind: "app", ephemeralPublic: sent.ephemeralPublic, commitment: sent.commitment });
    expect(await current(tokens.caio)).toBeNull();
    const early = await call("reveal", "PUT", tokens.newer, { id: created.id, body: { nonce: bytes(32) } });
    expect(early.status).toBe(409);
    expect(await errorOf(early)).toBe("link-waiting");
    expect((await call("answer", "PUT", tokens.newer, { id: created.id, body: { nonce: bytes(32) } })).status).toBe(403);
    expect((await call("answer", "PUT", tokens.caio, { id: created.id, body: { nonce: bytes(32) } })).status).toBe(404);
    const approverNonce = bytes(32);
    expect((await linkOf(await call("answer", "PUT", tokens.older, { id: created.id, body: { nonce: approverNonce } }))).approverNonce).toBe(approverNonce);
    expect((await call("answer", "PUT", tokens.spare, { id: created.id, body: { nonce: approverNonce } })).status).toBe(200);
    const late = await call("answer", "PUT", tokens.spare, { id: created.id, body: { nonce: bytes(32) } });
    expect(late.status).toBe(409);
    expect(await errorOf(late)).toBe("link-answered");
    expect((await current(tokens.newer))!.approverNonce).toBe(approverNonce);
    expect((await call("reveal", "PUT", tokens.older, { id: created.id, body: { nonce: bytes(32) } })).status).toBe(403);
    expect((await call("approval", "PUT", tokens.older, { id: created.id, body: { sealed: bytes(112), signature: bytes(64) } })).status).toBe(409);
    const requesterNonce = bytes(32);
    expect((await linkOf(await call("reveal", "PUT", tokens.newer, { id: created.id, body: { nonce: requesterNonce } }))).requesterNonce).toBe(requesterNonce);
    expect((await call("reveal", "PUT", tokens.newer, { id: created.id, body: { nonce: bytes(32) } })).status).toBe(409);
    expect((await current(tokens.older))!.requesterNonce).toBe(requesterNonce);
    const waiting = await call("claim", "POST", tokens.newer, { id: created.id });
    expect(waiting.status).toBe(409);
    expect((await call("approval", "PUT", tokens.older, { id: created.id, body: { sealed: bytes(100), signature: bytes(64) } })).status).toBe(400);
    expect((await call("approval", "PUT", tokens.newer, { id: created.id, body: { sealed: bytes(112), signature: bytes(64) } })).status).toBe(403);
    const sealed = bytes(112);
    const signature = bytes(64);
    expect((await call("approval", "PUT", tokens.older, { id: created.id, body: { sealed, signature } })).status).toBe(200);
    expect((await call("approval", "PUT", tokens.spare, { id: created.id, body: { sealed: bytes(112), signature: bytes(64) } })).status).toBe(409);
    expect((await current(tokens.newer))!.approved).toBe(true);
    expect(JSON.stringify(await current(tokens.newer))).not.toContain(sealed);
    expect((await call("claim", "POST", tokens.older, { id: created.id })).status).toBe(403);
    const claimed = await call("claim", "POST", tokens.newer, { id: created.id });
    expect(claimed.status).toBe(200);
    expect(await claimed.json()).toEqual({ sealed, signature });
    const left = await database.pool.query("SELECT 1 FROM device_link_requests WHERE user_id = $1", [lia.id]);
    expect(left.rows).toHaveLength(0);
    expect((await call("claim", "POST", tokens.newer, { id: created.id })).status).toBe(404);
    expect(await current(tokens.older)).toBeNull();
  });

  it("keeps one open request per account and lets the same computer ask again", async () => {
    const first = await linkOf(await call("links", "POST", tokens.newer, { body: offer() }), 201);
    const blocked = await call("links", "POST", tokens.spare, { body: offer() });
    expect(blocked.status).toBe(409);
    expect(await errorOf(blocked)).toBe("link-open");
    const again = await linkOf(await call("links", "POST", tokens.newer, { body: offer() }), 201);
    expect(again.id).not.toBe(first.id);
    expect((await current(tokens.older))!.id).toBe(again.id);
    expect((await call("link", "DELETE", tokens.older, { id: first.id })).status).toBe(404);
  });

  it("cancels the request on the third wrong code", async () => {
    const created = await linkOf(await call("links", "POST", tokens.newer, { body: offer() }), 201);
    expect((await call("miss", "POST", tokens.newer, { id: created.id })).status).toBe(404);
    expect(await (await call("miss", "POST", tokens.older, { id: created.id })).json()).toEqual({ attemptsLeft: 2, cancelled: false });
    expect(await (await call("miss", "POST", tokens.older, { id: created.id })).json()).toEqual({ attemptsLeft: 1, cancelled: false });
    expect((await current(tokens.older))!.attemptsLeft).toBe(1);
    expect(await (await call("miss", "POST", tokens.older, { id: created.id })).json()).toEqual({ attemptsLeft: 0, cancelled: true });
    expect(await current(tokens.older)).toBeNull();
    expect(await current(tokens.newer)).toBeNull();
    expect((await call("miss", "POST", tokens.older, { id: created.id })).status).toBe(404);
    expect((await call("answer", "PUT", tokens.older, { id: created.id, body: { nonce: bytes(32) } })).status).toBe(404);
  });

  it("lets the old computer refuse a request it did not expect", async () => {
    const created = await linkOf(await call("links", "POST", tokens.newer, { body: offer() }), 201);
    expect((await call("link", "DELETE", tokens.caio, { id: created.id })).status).toBe(404);
    expect((await call("link", "DELETE", tokens.older, { id: "nada" })).status).toBe(404);
    expect((await call("link", "DELETE", tokens.older, { id: created.id })).status).toBe(200);
    expect(await current(tokens.newer)).toBeNull();
    expect((await call("claim", "POST", tokens.newer, { id: created.id })).status).toBe(404);
    expect((await call("link", "DELETE", tokens.older, { id: created.id })).status).toBe(404);
  });

  it("limits how many requests an account makes in a row", async () => {
    for (let round = 0; round < 5; round += 1) {
      const created = await linkOf(await call("links", "POST", tokens.newer, { body: offer() }), 201);
      expect((await call("link", "DELETE", tokens.newer, { id: created.id })).status).toBe(200);
    }
    const refused = await call("links", "POST", tokens.newer, { body: offer() });
    expect(refused.status).toBe(429);
    expect(await errorOf(refused)).toBe("too-many-links");
    await database.pool.query("UPDATE device_link_requests SET expires_at = now() - interval '1 second' WHERE user_id = $1", [lia.id]);
    expect((await call("links", "POST", tokens.newer, { body: offer() })).status).toBe(201);
  });

  it("forgets expired requests and never keeps a sealed key after they expire", async () => {
    const created = await linkOf(await call("links", "POST", tokens.newer, { body: offer() }), 201);
    await call("answer", "PUT", tokens.older, { id: created.id, body: { nonce: bytes(32) } });
    await call("reveal", "PUT", tokens.newer, { id: created.id, body: { nonce: bytes(32) } });
    expect((await call("approval", "PUT", tokens.older, { id: created.id, body: { sealed: bytes(112), signature: bytes(64) } })).status).toBe(200);
    await database.pool.query("UPDATE device_link_requests SET expires_at = now() - interval '1 second' WHERE id = $1", [created.id]);
    expect(await current(tokens.newer)).toBeNull();
    expect((await call("claim", "POST", tokens.newer, { id: created.id })).status).toBe(404);
    expect(await deleteExpiredLinks(database.pool)).toBe(1);
    const left = await database.pool.query("SELECT 1 FROM device_link_requests");
    expect(left.rows).toHaveLength(0);
  });
});
