import { randomBytes } from "node:crypto";
import { newMeetingId } from "@/lib/ids";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { listMeetingsForViewer } from "@/lib/meetings";
import { generateNotesForMeeting } from "@/lib/notes/generate";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const BASE = "http://aveia.test";

const MODULES = {
  sealed: () => import("@/app/api/app/e2e/meetings/[id]/route"),
  list: () => import("@/app/api/app/e2e/meetings/route"),
  block: () => import("@/app/api/app/e2e/meetings/[id]/blocks/[minute]/route"),
  meeting: () => import("@/app/api/app/meetings/[id]/route"),
  notes: () => import("@/app/api/app/meetings/[id]/notes/route"),
  chunk: () => import("@/app/api/app/meetings/[id]/chunk/route"),
  micAudio: () => import("@/app/api/app/meetings/[id]/mic-audio/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, params: Record<string, string>, options: { body?: unknown; query?: string } = {}): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return handler(new Request(`${BASE}/api/test${options.query ?? ""}`, init), { params: Promise.resolve(params) });
}

function sealed(): string {
  return `e2e:v1:${randomBytes(64).toString("base64url")}`;
}

function wrap(email: string, kind: string): Record<string, unknown> {
  return { email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") };
}

async function errorOf(response: Response): Promise<{ status: number; error: string }> {
  return { status: response.status, error: ((await response.json()) as { error: string }).error };
}

describe.skipIf(!hasTestDatabase)("the server leaves a sealed meeting to the app", () => {
  let database: TestDatabase;
  let lia: Person;
  let rui: Person;
  const tokens = { lia: "", rui: "" };
  const previousEnv = { ...process.env };

  async function meeting(owner: Person): Promise<string> {
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, visibility) VALUES ($1, $2, 'ready', 'audio', 'private')", [id, owner.id]);
    return id;
  }

  async function seal(id: string, title: string): Promise<void> {
    const saved = await call("sealed", "PUT", tokens.lia, { id }, { body: { fields: { title }, wraps: ["owner", "summary", "transcript"].map((kind) => wrap(lia.email, kind)) } });
    expect(saved.status).toBe(200);
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    rui = await insertUser(database.pool, "rui.prado@exemplo.com", "Rui Prado");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.rui = (await createDeviceToken(database.pool, rui.id, "Mac do Rui", "app")).token;
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [lia.id, randomBytes(64), randomBytes(64)]);
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("refuses open text, audio and a server summary for a sealed meeting", async () => {
    const id = await meeting(lia);
    expect((await call("meeting", "PATCH", tokens.lia, { id }, { body: { title: "Antes de selar" } })).status).toBe(200);
    await seal(id, sealed());
    expect(await errorOf(await call("meeting", "PATCH", tokens.lia, { id }, { body: { title: "Revisão do piloto" } }))).toEqual({ status: 409, error: "sealed" });
    expect(await errorOf(await call("notes", "PUT", tokens.lia, { id }, { body: { myNotes: "anotação" } }))).toEqual({ status: 409, error: "sealed" });
    expect(await errorOf(await call("chunk", "POST", tokens.lia, { id }))).toEqual({ status: 409, error: "sealed" });
    expect(await errorOf(await call("micAudio", "POST", tokens.lia, { id }))).toEqual({ status: 409, error: "sealed" });
    expect((await call("meeting", "PATCH", tokens.rui, { id }, { body: { title: "De fora" } })).status).toBe(404);
    expect((await call("chunk", "POST", tokens.rui, { id })).status).toBe(404);
    expect(await generateNotesForMeeting(database.pool, id, { model: null })).toEqual({ ok: false, failure: "empty" });
    const state = await database.pool.query<{ state: string; title: string }>("SELECT state, title FROM meetings WHERE id = $1", [id]);
    expect(state.rows[0]).toEqual({ state: "ready", title: "Antes de selar" });
  });

  it("tells when the sealed content of a meeting last changed, transcript blocks included", async () => {
    const id = await meeting(lia);
    await seal(id, sealed());
    const changedAt = async (): Promise<{ head: string; one: string }> => {
      const heads = (await (await call("list", "GET", tokens.lia, {}, { query: `?ids=${id}` })).json()) as { meetings: { changedAt: string }[] };
      const one = ((await (await call("sealed", "GET", tokens.lia, { id })).json()) as { meeting: { changedAt: string } }).meeting;
      return { head: heads.meetings[0]?.changedAt ?? "", one: one.changedAt };
    };
    const before = await changedAt();
    expect(before.head).toBe(before.one);
    expect(Number.isNaN(Date.parse(before.head))).toBe(false);
    await database.pool.query("UPDATE meeting_e2e SET updated_at = now() - interval '1 hour' WHERE meeting_id = $1", [id]);
    const aged = await changedAt();
    expect(Date.parse(aged.head)).toBeLessThan(Date.parse(before.head));
    expect((await call("block", "PUT", tokens.lia, { id, minute: "3" }, { body: { sealed: sealed() } })).status).toBe(200);
    const after = await changedAt();
    expect(after.head).toBe(after.one);
    expect(Date.parse(after.head)).toBeGreaterThan(Date.parse(aged.head));
  });

  it("keeps transcript changes from who only holds the summary key", async () => {
    const id = await meeting(lia);
    await seal(id, sealed());
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3) ON CONFLICT DO NOTHING", [rui.id, randomBytes(64), randomBytes(64)]);
    await database.pool.query("INSERT INTO meeting_key_wraps (meeting_id, kind, user_id, key_version, wrap) VALUES ($1, 'summary', $2, 1, $3)", [id, rui.id, randomBytes(80)]);
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2)", [id, rui.email]);
    await database.pool.query("UPDATE meetings SET visibility = 'people' WHERE id = $1", [id]);
    await database.pool.query("UPDATE meeting_e2e SET updated_at = now() - interval '1 hour' WHERE meeting_id = $1", [id]);
    const headOf = async (token: string): Promise<string> => ((await (await call("list", "GET", token, {}, { query: `?ids=${id}` })).json()) as { meetings: { changedAt: string }[] }).meetings[0]?.changedAt ?? "";
    const before = { lia: await headOf(tokens.lia), rui: await headOf(tokens.rui) };
    expect(before.rui).toBe(before.lia);
    expect(before.rui).toMatch(/\.\d{6}Z$/);
    expect((await call("block", "PUT", tokens.lia, { id, minute: "4" }, { body: { sealed: sealed() } })).status).toBe(200);
    expect(await headOf(tokens.rui)).toBe(before.rui);
    expect(Date.parse(await headOf(tokens.lia))).toBeGreaterThan(Date.parse(before.lia));
  });

  it("marks sealed meetings in the list and hands the titles in one call only to who holds the key", async () => {
    const open = await meeting(lia);
    const closed = await meeting(lia);
    const title = sealed();
    await seal(closed, title);
    const items = await listMeetingsForViewer(database.pool, lia, { kind: "mine" });
    expect(items.find((item) => item.id === open)?.sealed).toBe(false);
    expect(items.find((item) => item.id === closed)?.sealed).toBe(true);
    const answer = (await (await call("list", "GET", tokens.lia, {}, { query: `?ids=${closed}&ids=${open}&ids=${closed}` })).json()) as { meetings: { id: string; fields: { title?: string }; wrap: { keyVersion: number } }[] };
    expect(answer.meetings).toHaveLength(1);
    expect(answer.meetings[0]).toMatchObject({ id: closed, fields: { title }, wrap: { keyVersion: 1 } });
    const other = (await (await call("list", "GET", tokens.rui, {}, { query: `?ids=${closed}` })).json()) as { meetings: unknown[] };
    expect(other.meetings).toEqual([]);
    expect(await errorOf(await call("list", "GET", tokens.lia, {}, { query: "" }))).toEqual({ status: 400, error: "invalid-ids" });
    process.env.AVEIA_E2E = "off";
    expect((await call("list", "GET", tokens.lia, {}, { query: `?ids=${closed}` })).status).toBe(404);
  });
});
