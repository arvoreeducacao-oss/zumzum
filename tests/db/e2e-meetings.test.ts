import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Sealed = { fields: Record<string, string>; wraps: { kind: string; keyVersion: number }[]; blocks: { minute: number; sealed: string }[] | null };

const BASE = "http://aveia.test";

const MODULES = {
  meeting: () => import("@/app/api/app/e2e/meetings/[id]/route"),
  block: () => import("@/app/api/app/e2e/meetings/[id]/blocks/[minute]/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, params: Record<string, string>, body?: unknown): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return handler(new Request(`${BASE}/api/app/e2e/meetings/${params.id}`, init), { params: Promise.resolve(params) });
}

function sealed(): string {
  return `e2e:v1:${randomBytes(64).toString("base64url")}`;
}

function wrap(email: string, kind: string, keyVersion = 1): Record<string, unknown> {
  return { email, kind, keyVersion, wrap: randomBytes(80).toString("base64url") };
}

async function errorOf(response: Response): Promise<{ status: number; error: string }> {
  return { status: response.status, error: ((await response.json()) as { error: string }).error };
}

describe.skipIf(!hasTestDatabase)("the server keeps meetings sealed in the app and hands each person only their keys", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let bia: Person;
  let rui: Person;
  const tokens = { lia: "", caio: "", bia: "", rui: "" };
  const previousEnv = { ...process.env };

  async function addKey(person: Person, version = 1): Promise<void> {
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, $2, $3, $4)", [person.id, version, randomBytes(64), randomBytes(64)]);
  }

  async function meeting(owner: Person, visibility: string, extra: { folderId?: string; shareTranscript?: boolean } = {}): Promise<string> {
    const id = `m-${randomBytes(6).toString("hex")}`;
    await database.pool.query(
      "INSERT INTO meetings (id, owner_id, state, source, visibility, folder_id, share_transcript) VALUES ($1, $2, 'ready', 'audio', $3, $4, $5)",
      [id, owner.id, visibility, extra.folderId ?? null, extra.shareTranscript ?? true],
    );
    return id;
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    bia = await insertUser(database.pool, "bia.nunes@exemplo.com", "Bia Nunes");
    rui = await insertUser(database.pool, "rui.prado@exemplo.com", "Rui Prado");
    for (const [name, person] of Object.entries({ lia, caio, bia, rui })) {
      tokens[name as keyof typeof tokens] = (await createDeviceToken(database.pool, person.id, `Mac de ${person.name}`, "app")).token;
    }
    await addKey(lia);
    await addKey(caio);
    await addKey(caio, 2);
    await addKey(bia);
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
    const id = await meeting(lia, "private");
    expect((await call("meeting", "GET", tokens.lia, { id })).status).toBe(404);
    expect((await call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(lia.email, "owner")] })).status).toBe(404);
    expect((await call("block", "PUT", tokens.lia, { id, minute: "0" }, { sealed: sealed() })).status).toBe(404);
  });

  it("refuses open text and a first save without the owner's key", async () => {
    const id = await meeting(lia, "private");
    expect(await errorOf(await call("meeting", "PUT", tokens.lia, { id }, { fields: { title: "Revisão do piloto" }, wraps: [wrap(lia.email, "owner")] }))).toEqual({ status: 400, error: "not-sealed" });
    expect(await errorOf(await call("meeting", "PUT", tokens.lia, { id }, { fields: { color: sealed() } }))).toEqual({ status: 400, error: "invalid-field" });
    expect(await errorOf(await call("meeting", "PUT", tokens.lia, { id }, { fields: { title: sealed() } }))).toEqual({ status: 400, error: "owner-wrap-required" });
    expect(await errorOf(await call("block", "PUT", tokens.lia, { id, minute: "0" }, { sealed: sealed() }))).toEqual({ status: 409, error: "not-sealed-meeting" });
    expect((await database.pool.query("SELECT 1 FROM meeting_e2e WHERE meeting_id = $1", [id])).rows).toHaveLength(0);
  });

  it("keeps fields, keys and one block per minute for the owner", async () => {
    const id = await meeting(lia, "private");
    const title = sealed();
    const saved = await call("meeting", "PUT", tokens.lia, { id }, { fields: { title, ownerNotes: sealed() }, wraps: ["owner", "summary", "transcript"].map((kind) => wrap(lia.email, kind)) });
    expect(saved.status).toBe(200);
    expect(await errorOf(await call("block", "PUT", tokens.lia, { id, minute: "1440" }, { sealed: sealed() }))).toEqual({ status: 400, error: "invalid-minute" });
    expect(await errorOf(await call("block", "PUT", tokens.lia, { id, minute: "0" }, { sealed: "Lia: bom dia" }))).toEqual({ status: 400, error: "not-sealed" });
    expect((await call("block", "PUT", tokens.lia, { id, minute: "0" }, { sealed: sealed() })).status).toBe(200);
    const latest = sealed();
    expect((await call("block", "PUT", tokens.lia, { id, minute: "0" }, { sealed: latest })).status).toBe(200);
    expect((await call("block", "PUT", tokens.lia, { id, minute: "1" }, { sealed: sealed() })).status).toBe(200);
    expect((await call("block", "PUT", tokens.caio, { id, minute: "2" }, { sealed: sealed() })).status).toBe(403);
    const read = (await (await call("meeting", "GET", tokens.lia, { id })).json()) as { meeting: Sealed };
    expect(read.meeting.fields.title).toBe(title);
    expect(read.meeting.fields.ownerNotes).toBeDefined();
    expect(read.meeting.wraps.map((item) => item.kind)).toEqual(["owner", "summary", "transcript"]);
    expect(read.meeting.blocks?.map((block) => block.minute)).toEqual([0, 1]);
    expect(read.meeting.blocks?.[0]?.sealed).toBe(latest);
  });

  it("wraps for a shared person only what the owner can share, on the person's current key", async () => {
    const id = await meeting(lia, "people", { shareTranscript: false });
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2), ($1, $3)", [id, caio.email, rui.email]);
    expect((await call("meeting", "PUT", tokens.lia, { id }, { fields: { title: sealed(), speakers: sealed() }, wraps: [wrap(lia.email, "owner"), wrap(lia.email, "summary"), wrap(lia.email, "transcript")] })).status).toBe(200);
    expect(await errorOf(await call("meeting", "PUT", tokens.caio, { id }, { wraps: [wrap(caio.email, "summary", 2)] }))).toEqual({ status: 403, error: "forbidden" });
    expect(await errorOf(await call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(caio.email, "summary", 1)] }))).toEqual({ status: 409, error: "stale-key" });
    expect(await errorOf(await call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(rui.email, "summary")] }))).toEqual({ status: 409, error: "no-key" });
    expect(await errorOf(await call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(caio.email, "transcript", 2)] }))).toEqual({ status: 403, error: "forbidden" });
    expect(await errorOf(await call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(caio.email, "owner", 2)] }))).toEqual({ status: 403, error: "forbidden" });
    expect(await errorOf(await call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(bia.email, "summary")] }))).toEqual({ status: 403, error: "forbidden" });
    const caioWrap = wrap(caio.email, "summary", 2);
    expect((await call("meeting", "PUT", tokens.lia, { id }, { wraps: [caioWrap] })).status).toBe(200);
    const read = (await (await call("meeting", "GET", tokens.caio, { id })).json()) as { meeting: Sealed };
    expect(read.meeting.wraps).toEqual([{ kind: "summary", keyVersion: 2, wrap: caioWrap.wrap }]);
    expect(Object.keys(read.meeting.fields)).toEqual(["title"]);
    expect(read.meeting.blocks).toBeNull();
    await database.pool.query("DELETE FROM meeting_shares WHERE meeting_id = $1 AND email = $2", [id, caio.email]);
    expect((await call("meeting", "GET", tokens.caio, { id })).status).toBe(404);
  });

  it("gives a team member nothing until someone wraps the meeting for them", async () => {
    const folder = await database.pool.query<{ id: string }>("INSERT INTO folders (name, created_by) VALUES ('Time do piloto', $1) RETURNING id", [lia.id]);
    const folderId = folder.rows[0]!.id;
    await database.pool.query("INSERT INTO folder_members (folder_id, user_id) VALUES ($1, $2), ($1, $3)", [folderId, lia.id, bia.id]);
    const id = await meeting(lia, "folder", { folderId });
    expect((await call("meeting", "PUT", tokens.lia, { id }, { fields: { title: sealed() }, wraps: [wrap(lia.email, "owner")] })).status).toBe(200);
    expect((await call("meeting", "GET", tokens.bia, { id })).status).toBe(404);
    expect((await call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(bia.email, "summary"), wrap(bia.email, "transcript")] })).status).toBe(200);
    const read = (await (await call("meeting", "GET", tokens.bia, { id })).json()) as { meeting: Sealed };
    expect(read.meeting.wraps.map((item) => item.kind)).toEqual(["summary", "transcript"]);
    expect(read.meeting.blocks).toEqual([]);
    expect((await call("meeting", "GET", tokens.rui, { id })).status).toBe(404);
  });

  it("lets the owner wrap a meeting of an open team for any company account with a key", async () => {
    const folder = await database.pool.query<{ id: string }>("INSERT INTO folders (name, created_by, is_public) VALUES ('Time aberto', $1, true) RETURNING id", [lia.id]);
    const id = await meeting(lia, "folder", { folderId: folder.rows[0]!.id });
    expect((await call("meeting", "PUT", tokens.lia, { id }, { fields: { title: sealed() }, wraps: [wrap(lia.email, "owner"), wrap(bia.email, "summary"), wrap(caio.email, "summary", 2)] })).status).toBe(200);
    const read = (await (await call("meeting", "GET", tokens.caio, { id })).json()) as { meeting: Sealed };
    expect(read.meeting.wraps).toEqual([expect.objectContaining({ kind: "summary", keyVersion: 2 })]);
  });

  it("waits for a key change that is in flight and then refuses the stale wrap", async () => {
    const id = await meeting(lia, "people");
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2)", [id, bia.email]);
    expect((await call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(lia.email, "owner")] })).status).toBe(200);
    const rotation = await database.pool.connect();
    try {
      await rotation.query("BEGIN");
      await rotation.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`user-keys:${bia.id}`]);
      await rotation.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 2, $2, $3)", [bia.id, randomBytes(64), randomBytes(64)]);
      const pending = call("meeting", "PUT", tokens.lia, { id }, { wraps: [wrap(bia.email, "summary", 1)] });
      await new Promise((resolve) => setTimeout(resolve, 200));
      await rotation.query("COMMIT");
      expect(await errorOf(await pending)).toEqual({ status: 409, error: "stale-key" });
    } finally {
      rotation.release();
    }
  });
});
