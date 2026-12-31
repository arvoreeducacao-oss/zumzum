import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newMeetingId } from "@/lib/ids";
import { SEALED_TASK_MARKS } from "@/lib/tasks";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const BASE = "http://aveia.test";
const TASK = "00000000000000a1";

const MODULES = {
  sealed: () => import("@/app/api/app/e2e/meetings/[id]/route"),
  note: () => import("@/app/api/app/meetings/[id]/note/route"),
  task: () => import("@/app/api/app/meetings/[id]/tasks/[taskId]/route"),
  tasks: () => import("@/app/api/app/tasks/route"),
  heads: () => import("@/app/api/app/e2e/meetings/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, params: Record<string, string>, body?: unknown, query = ""): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (body !== undefined) init.body = JSON.stringify(body);
  return handler(new Request(`${BASE}/api/test${query}`, init), { params: Promise.resolve(params) });
}

function sealed(): string {
  return `e2e:v1:${randomBytes(64).toString("base64url")}`;
}

describe.skipIf(!hasTestDatabase)("the app opens a sealed meeting and keeps each person's done tasks", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let token = "";
  let caioToken = "";
  const previousEnv = { ...process.env };

  async function meeting(): Promise<string> {
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, visibility) VALUES ($1, $2, 'ready', 'audio', 'private')", [id, lia.id]);
    return id;
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    token = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    caioToken = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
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

  it("done mark on a sealed meeting is per person and needs a 16-hex id", async () => {
    const id = await meeting();
    const wraps = ["owner", "summary", "transcript"].map((kind) => ({ email: lia.email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") }));
    expect((await call("sealed", "PUT", token, { id }, { fields: { title: sealed(), tasks: sealed() }, wraps })).status).toBe(200);
    expect((await call("task", "PUT", token, { id, taskId: TASK }, { done: true })).status).toBe(200);
    expect((await call("task", "PUT", token, { id, taskId: "not-a-task" }, { done: true })).status).toBe(404);
    const view = (await (await call("note", "GET", token, { id })).json()) as { meeting: { sealed: boolean }; doneTaskIds?: string[]; myNotes: string };
    expect(view.meeting.sealed).toBe(true);
    expect(view.doneTaskIds).toEqual([TASK]);
    expect(view.myNotes).toBe("");
  });

  it("stops new marks on a sealed meeting past the cap and still updates the ones it has", async () => {
    const id = await meeting();
    const wraps = ["owner", "summary"].map((kind) => ({ email: lia.email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") }));
    expect((await call("sealed", "PUT", token, { id }, { fields: { tasks: sealed() }, wraps })).status).toBe(200);
    const ids = Array.from({ length: SEALED_TASK_MARKS }, (_, index) => index.toString(16).padStart(16, "0"));
    await database.pool.query("INSERT INTO task_marks (user_id, meeting_id, task_id, done) SELECT $1, $2, unnest($3::text[]), true", [lia.id, id, ids]);
    expect((await call("task", "PUT", token, { id, taskId: "ffffffffffffffff" }, { done: true })).status).toBe(409);
    expect((await call("task", "PUT", token, { id, taskId: "0".padStart(16, "0") }, { done: false })).status).toBe(200);
  });

  it("keeps checking the task list of a meeting that is not sealed", async () => {
    const id = await meeting();
    expect((await call("task", "PUT", token, { id, taskId: TASK }, { done: true })).status).toBe(404);
    const view = (await (await call("note", "GET", token, { id })).json()) as { meeting: { sealed: boolean }; doneTaskIds?: string[] };
    expect(view.meeting.sealed).toBe(false);
    expect(view.doneTaskIds).toBeUndefined();
  });

  it("lists a sealed meeting for my tasks only to a person holding its summary key", async () => {
    const folder = await database.pool.query<{ id: string }>("INSERT INTO folders (name, created_by) VALUES ('Produto', $1) RETURNING id", [lia.id]);
    const folderId = folder.rows[0]!.id;
    for (const member of [lia, caio]) await database.pool.query("INSERT INTO folder_members (folder_id, user_id, added_by) VALUES ($1, $2, $3)", [folderId, member.id, lia.id]);
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, visibility, folder_id, started_at) VALUES ($1, $2, 'ready', 'audio', 'folder', $3, now())", [id, lia.id, folderId]);
    const wraps = ["owner", "summary"].map((kind) => ({ email: lia.email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") }));
    expect((await call("sealed", "PUT", token, { id }, { fields: { title: sealed(), tasks: sealed() }, wraps })).status).toBe(200);
    expect((await call("task", "PUT", token, { id, taskId: TASK }, { done: true })).status).toBe(200);
    type TasksView = { groups: { meetingId: string }[]; sealed: { meetingId: string; owned: boolean; doneTaskIds: string[] }[] };
    const mine = (await (await call("tasks", "GET", token, {})).json()) as TasksView;
    expect(mine.sealed.find((meeting) => meeting.meetingId === id)).toMatchObject({ owned: true, doneTaskIds: [TASK] });
    expect(mine.groups.some((group) => group.meetingId === id)).toBe(false);
    const theirs = (await (await call("tasks", "GET", caioToken, {})).json()) as TasksView;
    expect(theirs.sealed.some((meeting) => meeting.meetingId === id)).toBe(false);
  });

  it("hands the sealed tasks in the batch only when asked, for up to 30 meetings", async () => {
    const id = await meeting();
    const tasks = sealed();
    const wraps = ["owner", "summary"].map((kind) => ({ email: lia.email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") }));
    expect((await call("sealed", "PUT", token, { id }, { fields: { title: sealed(), tasks }, wraps })).status).toBe(200);
    type Heads = { meetings: { id: string; fields: Record<string, string> }[] };
    const plain = (await (await call("heads", "GET", token, {}, undefined, `?ids=${id}`)).json()) as Heads;
    expect(Object.keys(plain.meetings[0]!.fields)).toEqual(["title"]);
    const withTasks = (await (await call("heads", "GET", token, {}, undefined, `?ids=${id}&with=tasks`)).json()) as Heads;
    expect(withTasks.meetings[0]!.fields.tasks).toBe(tasks);
    const many = Array.from({ length: 31 }, (_, index) => `ids=m${index}`).join("&");
    expect((await call("heads", "GET", token, {}, undefined, `?${many}&with=tasks`)).status).toBe(400);
    expect((await call("heads", "GET", token, {}, undefined, `?${many}`)).status).toBe(200);
  });
});
