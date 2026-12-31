import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newMeetingId } from "@/lib/ids";
import { createMeeting, endMeeting, upsertCaptionLines } from "@/lib/meetings";
import { generateNotesForMeeting, type NotesModel } from "@/lib/notes/generate";
import { summarizeInBackground } from "@/lib/route-helpers";
import { isSummaryRunningHere } from "@/lib/summary-runs";
import { createDeviceToken } from "@/lib/users";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const announced = vi.hoisted(() => [] as Promise<void>[]);

vi.mock("@/lib/phone-notices", async (original) => {
  const actual = await original<typeof import("@/lib/phone-notices")>();
  return {
    ...actual,
    announceSummaryReady: (...input: Parameters<typeof actual.announceSummaryReady>) => {
      const sending = actual.announceSummaryReady(...input);
      announced.push(sending);
      return sending;
    },
  };
});

const answer = {
  title: "Piloto de leitura na rede",
  summary: "O time combinou o piloto.",
  sections: [{ title: "Decisões", items: [{ text: "Começar o piloto em março.", fromMyNotes: false }] }],
  tasks: [],
};

const fake: NotesModel = {
  id: "fake-model",
  async generate() {
    return answer;
  },
};

vi.mock("ai", async (original) => ({ ...(await original<typeof import("ai")>()), generateText: async () => ({ output: answer, providerMetadata: {} }) }));

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const HOUR = 60 * 60 * 1000;

describe.skipIf(!hasTestDatabase)("phone notice when a summary gets ready", () => {
  let database: TestDatabase;
  let lia: Person;
  let token = "";
  const previousEnv = { ...process.env };
  const sent = vi.fn(async (_url: string, _init: RequestInit) => {
    void _url;
    void _init;
    return new Response(null, { status: 202 });
  });

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    token = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [lia.id, randomBytes(64), randomBytes(64)]);
  });

  beforeEach(() => {
    process.env.AVEIA_PHONE_NOTICE_URL = "https://notices.example.com/signed/v1/notices";
    process.env.AVEIA_PUBLIC_URL = "https://zumzum.example.com";
    process.env.AWS_ACCESS_KEY_ID = "AKIDEXAMPLE";
    process.env.AWS_SECRET_ACCESS_KEY = "example-secret";
    process.env.AWS_SESSION_TOKEN = "example-session";
    process.env.AI_GATEWAY_API_KEY = "example-gateway";
    vi.stubGlobal("fetch", sent);
  });

  afterEach(async () => {
    await Promise.all(announced.splice(0));
    sent.mockClear();
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  async function recorded(endedAgo = 0): Promise<string> {
    const endedAt = new Date(Date.now() - endedAgo);
    const startedAt = new Date(endedAt.getTime() - HOUR);
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Salário do Caio", source: "app", now: startedAt });
    await upsertCaptionLines(database.pool, id, [{ key: "a", speaker: "Caio Tavares", text: "vamos de piloto em março", seenAt: startedAt.getTime() }]);
    await endMeeting(database.pool, id, "stopped", endedAt);
    return id;
  }

  async function notices(): Promise<Record<string, unknown>[]> {
    await Promise.all(announced);
    return sent.mock.calls.map((call) => JSON.parse(call[1].body as string) as Record<string, unknown>);
  }

  async function call(route: () => Promise<unknown>, method: string, id: string, body?: unknown): Promise<Response> {
    const handler = ((await route()) as Record<string, Handler>)[method]!;
    const request = new Request("http://aveia.test/api/test", {
      method,
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json" },
      body: JSON.stringify(body ?? {}),
    });
    return handler(request, { params: Promise.resolve({ id }) });
  }

  async function finished(id: string): Promise<void> {
    await vi.waitFor(() => expect(isSummaryRunningHere(id)).toBe(false), { timeout: 10_000 });
    const state = await queryMeeting<{ state: string }>(database.pool, "SELECT state FROM meetings WHERE id = $1", [id]);
    expect(state.rows[0]!.state).toBe("ready");
  }

  it("tells the owner once, the first time the server writes the summary", async () => {
    const id = await recorded();
    summarizeInBackground(database.pool, id, lia.name);
    await finished(id);
    expect(await notices()).toEqual([
      { id: `summary:${id}`, to: [lia.email], title: "O resumo da reunião ficou pronto", body: "Toque para ler no ZumZum.", url: `https://zumzum.example.com/n/${id}` },
    ]);
    await generateNotesForMeeting(database.pool, id, { model: fake });
    expect(await notices()).toHaveLength(1);
  });

  it("stays quiet when the person asks for the summary again, even if the first try failed", async () => {
    const id = await recorded();
    await database.pool.query("UPDATE meetings SET state = 'summary-failed', summary_error = 'model-error' WHERE id = $1", [id]);
    const response = await call(() => import("@/app/api/app/meetings/[id]/regenerate/route"), "POST", id);
    expect(response.status).toBe(202);
    await finished(id);
    expect(await notices()).toEqual([]);
  });

  it("stays quiet about an old meeting", async () => {
    const id = await recorded(25 * HOUR);
    expect((await generateNotesForMeeting(database.pool, id, { model: fake })).ok).toBe(true);
    expect(await notices()).toEqual([]);
  });

  it("stays quiet without the variable", async () => {
    delete process.env.AVEIA_PHONE_NOTICE_URL;
    const id = await recorded();
    expect((await generateNotesForMeeting(database.pool, id, { model: fake })).ok).toBe(true);
    expect(await notices()).toEqual([]);
  });

  it("does not hold the summary while the notice is on its way", async () => {
    let release: (response: Response) => void = () => {};
    sent.mockImplementationOnce(() => new Promise<Response>((resolve) => (release = resolve)));
    const id = await recorded();
    expect((await generateNotesForMeeting(database.pool, id, { model: fake })).ok).toBe(true);
    await vi.waitFor(() => expect(sent).toHaveBeenCalledTimes(1));
    release(new Response(null, { status: 202 }));
  });

  function sealed(): string {
    return `e2e:v1:${randomBytes(64).toString("base64url")}`;
  }

  async function sealedMeeting(endedAgo = 0): Promise<string> {
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, visibility, ended_at) VALUES ($1, $2, 'ready', 'app', 'private', $3)", [id, lia.id, new Date(Date.now() - endedAgo)]);
    const wraps = ["owner", "summary", "transcript"].map((kind) => ({ email: lia.email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") }));
    expect((await save(id, { title: sealed() }, wraps)).status).toBe(200);
    return id;
  }

  function save(id: string, fields: Record<string, string>, wraps: unknown[] = []): Promise<Response> {
    process.env.AVEIA_E2E = "on";
    return call(() => import("@/app/api/app/e2e/meetings/[id]/route"), "PUT", id, { fields, wraps });
  }

  it("tells the owner when the app saves the first sealed summary, and only then", async () => {
    const id = await sealedMeeting();
    expect(await notices()).toEqual([]);
    expect((await save(id, { summary: sealed() })).status).toBe(200);
    expect((await notices()).map((notice) => [notice.id, notice.to])).toEqual([[`summary:${id}`, [lia.email]]]);
    expect((await save(id, { summary: sealed() })).status).toBe(200);
    expect(await notices()).toHaveLength(1);
  });

  it("stays quiet about the sealed summary of an old meeting", async () => {
    const id = await sealedMeeting(25 * HOUR);
    expect((await save(id, { summary: sealed() })).status).toBe(200);
    expect(await notices()).toEqual([]);
  });
});
