import { createHash, generateKeyPairSync, randomBytes, sign, type KeyObject } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { accountStatement, keyChangeStatement, signedMessage } from "@/lib/e2e-keys";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Identity = { bytes: Buffer; encoded: string; privateKey: KeyObject };
type StoredKey = { version: number; publicIdentity: string; endorsement: string | null; recoverySlots: number[] };

const BASE = "http://aveia.test";

const MODULES = {
  keys: () => import("@/app/api/app/keys/route"),
  recovery: () => import("@/app/api/app/keys/recovery/route"),
  slot: () => import("@/app/api/app/keys/recovery/[slot]/route"),
  people: () => import("@/app/api/app/keys/people/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, options: { body?: unknown; query?: string; params?: Record<string, string> } = {}): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler | undefined;
  if (!handler) throw new Error(`${name} does not export ${method}`);
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return handler(new Request(`${BASE}/api/app/keys${options.query ?? ""}`, init), { params: Promise.resolve(options.params ?? {}) });
}

function newIdentity(): Identity {
  const pair = generateKeyPairSync("ed25519");
  const signing = pair.publicKey.export({ format: "der", type: "spki" }).subarray(12);
  const bytes = Buffer.concat([randomBytes(32), signing]);
  return { bytes, encoded: bytes.toString("base64url"), privateKey: pair.privateKey };
}

function signWith(identity: Identity, purpose: string, message: Buffer): string {
  return sign(null, signedMessage(purpose, message), identity.privateKey).toString("base64url");
}

function wraps(): { slot: number; wrap: string }[] {
  return Array.from({ length: 10 }, (_, slot) => ({ slot, wrap: randomBytes(133).toString("base64url") }));
}

function registration(identity: Identity, email: string, extra: Record<string, unknown> = {}): Record<string, unknown> {
  return { publicIdentity: identity.encoded, accountSignature: signWith(identity, "account", accountStatement(identity.bytes, email)), recoveryWraps: wraps(), ...extra };
}

async function keyOf(response: Response): Promise<StoredKey> {
  expect(response.status).toBe(200);
  return ((await response.json()) as { key: StoredKey }).key;
}

describe.skipIf(!hasTestDatabase)("the app keeps public keys and recovery code wraps", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const tokens = { lia: "", caio: "", liaExtension: "" };
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia", "extension")).token;
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("hides every route while the flag is off", async () => {
    process.env.AVEIA_E2E = "off";
    expect((await call("keys", "GET", tokens.lia)).status).toBe(404);
    expect((await call("keys", "PUT", tokens.lia, { body: registration(newIdentity(), lia.email) })).status).toBe(404);
    expect((await call("recovery", "GET", tokens.lia)).status).toBe(404);
    expect((await call("slot", "DELETE", tokens.lia, { params: { slot: "0" } })).status).toBe(404);
    expect((await call("people", "GET", tokens.lia, { query: "?email=caio.tavares@exemplo.com" })).status).toBe(404);
  });

  it("opens the routes only for the listed people while the flag is off", async () => {
    process.env.AVEIA_E2E = "off";
    process.env.AVEIA_E2E_EMAILS = " Lia.Moreira@exemplo.com , ";
    try {
      expect((await call("keys", "GET", tokens.lia)).status).toBe(404);
      expect((await call("people", "GET", tokens.lia, { query: "?email=caio.tavares@exemplo.com" })).status).toBe(200);
      expect((await call("people", "GET", tokens.caio, { query: "?email=lia.moreira@exemplo.com" })).status).toBe(404);
      expect((await call("keys", "GET", tokens.caio)).status).toBe(404);
    } finally {
      delete process.env.AVEIA_E2E_EMAILS;
    }
  });

  it("answers only to the app token", async () => {
    expect((await call("keys", "GET", tokens.liaExtension)).status).toBe(401);
    expect((await call("keys", "GET", "nada")).status).toBe(401);
  });

  it("registers a key, keeps it on a repeat and refuses a key signed for another account", async () => {
    expect((await call("keys", "GET", tokens.caio)).status).toBe(404);
    const caioKey = newIdentity();
    expect((await call("keys", "PUT", tokens.caio, { body: registration(caioKey, lia.email) })).status).toBe(400);
    const body = registration(caioKey, caio.email);
    const first = await keyOf(await call("keys", "PUT", tokens.caio, { body }));
    expect(first).toMatchObject({ version: 1, publicIdentity: caioKey.encoded, endorsement: null, recoverySlots: [0, 1, 2, 3, 4, 5, 6, 7, 8, 9] });
    const again = await keyOf(await call("keys", "PUT", tokens.caio, { body: registration(caioKey, caio.email) }));
    expect(again.version).toBe(1);
    expect(await keyOf(await call("keys", "GET", tokens.caio))).toMatchObject({ version: 1, publicIdentity: caioKey.encoded });
  });

  it("moves to a new key only with the old key's endorsement or an explicit reset", async () => {
    const first = newIdentity();
    await keyOf(await call("keys", "PUT", tokens.lia, { body: registration(first, lia.email) }));
    const second = newIdentity();
    const refused = await call("keys", "PUT", tokens.lia, { body: registration(second, lia.email) });
    expect(refused.status).toBe(409);
    expect(((await refused.json()) as { error: string }).error).toBe("key-exists");
    const forged = await call("keys", "PUT", tokens.lia, { body: registration(second, lia.email, { endorsement: signWith(second, "key-change", keyChangeStatement(second.bytes, 2)) }) });
    expect(forged.status).toBe(409);
    const endorsed = await keyOf(await call("keys", "PUT", tokens.lia, { body: registration(second, lia.email, { endorsement: signWith(first, "key-change", keyChangeStatement(second.bytes, 2)) }) }));
    expect(endorsed.version).toBe(2);
    expect(endorsed.endorsement).not.toBeNull();
    const third = newIdentity();
    const reset = await keyOf(await call("keys", "PUT", tokens.lia, { body: registration(third, lia.email, { reset: true }) }));
    expect(reset).toMatchObject({ version: 3, publicIdentity: third.encoded, endorsement: null });
    const versions = await database.pool.query<{ version: number }>("SELECT version FROM user_keys WHERE user_id = $1 ORDER BY version", [lia.id]);
    expect(versions.rows.map((row) => row.version)).toEqual([1, 2, 3]);
  });

  it("hands back the wraps, spends a slot once and replaces the set for the current key only", async () => {
    const listed = await call("recovery", "GET", tokens.lia);
    expect(listed.status).toBe(200);
    const found = (await listed.json()) as { version: number; wraps: { slot: number; wrap: string }[] };
    expect(found.version).toBe(3);
    expect(found.wraps).toHaveLength(10);
    const digestOf = (slot: number) => `?wrap=${createHash("sha256").update(Buffer.from(found.wraps[slot]!.wrap, "base64url")).digest("base64url")}`;
    expect((await call("slot", "DELETE", tokens.lia, { params: { slot: "4" } })).status).toBe(400);
    expect((await call("slot", "DELETE", tokens.lia, { params: { slot: "4" }, query: digestOf(5) })).status).toBe(404);
    expect((await call("slot", "DELETE", tokens.lia, { params: { slot: "4" }, query: digestOf(4) })).status).toBe(200);
    expect((await call("slot", "DELETE", tokens.lia, { params: { slot: "4" }, query: digestOf(4) })).status).toBe(404);
    expect((await call("slot", "DELETE", tokens.lia, { params: { slot: "12" }, query: digestOf(4) })).status).toBe(404);
    expect((await call("slot", "DELETE", tokens.caio, { params: { slot: "4" }, query: digestOf(4) })).status).toBe(404);
    expect((await keyOf(await call("keys", "GET", tokens.lia))).recoverySlots).toEqual([0, 1, 2, 3, 5, 6, 7, 8, 9]);
    const stale = await call("recovery", "PUT", tokens.lia, { body: { version: 2, recoveryWraps: wraps() } });
    expect(stale.status).toBe(409);
    const replaced = await call("recovery", "PUT", tokens.lia, { body: { version: 3, recoveryWraps: wraps() } });
    expect(replaced.status).toBe(200);
    expect(((await replaced.json()) as { recoverySlots: number[] }).recoverySlots).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
    const old = await database.pool.query<{ count: string }>("SELECT count(*) FROM user_recovery_wraps WHERE user_id = $1 AND key_version < 3", [lia.id]);
    expect(Number(old.rows[0]!.count)).toBe(20);
  });

  it("finds the latest public key of each person by email", async () => {
    const response = await call("people", "GET", tokens.caio, { query: "?email=LIA.MOREIRA@exemplo.com&email=caio.tavares@exemplo.com&email=ninguem@exemplo.com" });
    expect(response.status).toBe(200);
    const { people } = (await response.json()) as { people: { email: string; version: number }[] };
    expect(people.map((person) => [person.email, person.version])).toEqual([
      ["caio.tavares@exemplo.com", 1],
      ["lia.moreira@exemplo.com", 3],
    ]);
    expect((await call("people", "GET", tokens.caio)).status).toBe(400);
  });
});
