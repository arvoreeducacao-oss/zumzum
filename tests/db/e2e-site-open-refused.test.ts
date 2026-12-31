import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { newMeetingId } from "@/lib/ids";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const BASE = "http://aveia.test";

describe.skipIf(!hasTestDatabase)("the site never records in the open for an account that records sealed", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const tokens = { caioExtension: "", caioApp: "" };
  const previousEnv = { ...process.env };

  const errorOf = async (response: Response) => ({ status: response.status, error: ((await response.json()) as { error: string }).error });
  const countMeetings = async () => Number((await database.pool.query<{ count: string }>("SELECT count(*) FROM meetings")).rows[0]?.count ?? 0);

  const startOnSite = async (person: Person, body: Record<string, unknown> = { sources: ["mic"], title: "Planejamento" }) => {
    const { POST } = await import("@/app/api/meetings/route");
    return (POST as unknown as Handler)(
      new Request(`${BASE}/api/meetings`, { method: "POST", headers: { "x-auth-request-email": person.email, "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({}) },
    );
  };

  const openMeeting = async (owner: Person): Promise<string> => {
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, audio_sources) VALUES ($1, $2, 'recording', 'audio', '{mic}')", [id, owner.id]);
    return id;
  };

  const sendAudio = async (route: "chunk" | "call-audio", owner: Person, meetingId: string) => {
    const routeModule = route === "chunk" ? await import("@/app/api/meetings/[id]/chunk/route") : await import("@/app/api/meetings/[id]/call-audio/route");
    const handler = routeModule.POST as unknown as Handler;
    const at = Date.now() - 1000;
    return handler(
      new Request(`${BASE}/api/meetings/${meetingId}/${route}?source=mic&at=${at}&ms=1000`, {
        method: "POST",
        headers: { "x-auth-request-email": owner.email, "content-type": "audio/webm" },
        body: new Uint8Array(randomBytes(256)),
      }),
      { params: Promise.resolve({ id: meetingId }) },
    );
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_MIN_RECORDING_VERSION;
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [lia.id, randomBytes(64), randomBytes(64)]);
    tokens.caioExtension = (await createDeviceToken(database.pool, caio.id, "Chrome do Caio")).token;
    tokens.caioApp = (await createDeviceToken(database.pool, caio.id, "Atalho do iPhone", "app")).token;
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
    delete process.env.AVEIA_E2E_EMAILS;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("refuses a browser start without the meeting keys, with or without a key on the account", async () => {
    const before = await countMeetings();
    expect(await errorOf(await startOnSite(caio))).toEqual({ status: 409, error: "e2e-required" });
    expect(await errorOf(await startOnSite(lia))).toEqual({ status: 409, error: "e2e-required" });
    expect(await countMeetings()).toBe(before);
  });

  it("still starts in the open for an account outside end-to-end", async () => {
    process.env.AVEIA_E2E = "off";
    expect((await startOnSite(caio)).status).toBe(201);
  });

  it("refuses open audio parts and the whole call audio on an open meeting", async () => {
    const id = await openMeeting(caio);
    expect(await errorOf(await sendAudio("chunk", caio, id))).toEqual({ status: 409, error: "e2e-required" });
    expect(await errorOf(await sendAudio("call-audio", caio, id))).toEqual({ status: 409, error: "e2e-required" });
    const chunks = await database.pool.query("SELECT 1 FROM audio_chunks WHERE meeting_id = $1", [id]);
    expect(chunks.rows).toHaveLength(0);
  });

  it("refuses a caption start from the browser extension", async () => {
    const { POST } = await import("@/app/api/ext/captions/route");
    const before = await countMeetings();
    const started = await POST(
      new Request(`${BASE}/api/ext/captions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${tokens.caioExtension}` },
        body: JSON.stringify({ command: "start", captions: true, inCall: true, sentAt: Date.now(), title: "Contrato", tab: 3, id: 1, lines: [{ key: "k1", speaker: "Lia Moreira", text: "Oi", seenAt: Date.now() }] }),
      }),
    );
    expect(await errorOf(started)).toEqual({ status: 409, error: "e2e-required" });
    expect(await countMeetings()).toBe(before);
  });

  it("takes no more open caption text on a session that started in the open, and still lets it stop", async () => {
    const { POST } = await import("@/app/api/ext/captions/route");
    const send = (command: string, lines: { key: string; speaker: string; text: string; seenAt: number }[] = []) =>
      POST(
        new Request(`${BASE}/api/ext/captions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${tokens.caioExtension}` },
          body: JSON.stringify({ command, captions: true, inCall: true, sentAt: Date.now(), title: "Contrato", tab: 4, id: 1, lines }),
        }),
      );
    process.env.AVEIA_E2E = "off";
    const started = await send("start");
    const { meetingId } = (await started.json()) as { meetingId: string };
    process.env.AVEIA_E2E = "on";
    expect(await errorOf(await send("lines", [{ key: "k2", speaker: "Lia Moreira", text: "Oi", seenAt: Date.now() }]))).toEqual({ status: 409, error: "e2e-required" });
    const lines = await database.pool.query("SELECT 1 FROM transcript_lines WHERE meeting_id = $1", [meetingId]);
    expect(lines.rows).toHaveLength(0);
    expect((await send("stop")).status).toBe(200);
  });

  it("refuses a recording sent whole from the phone, by the shortcut or by sharing", async () => {
    const before = await countMeetings();
    const { POST: shortcut } = await import("@/app/api/app/recordings/route");
    const sent = await shortcut(
      new Request(`${BASE}/api/app/recordings`, { method: "POST", headers: { authorization: `Bearer ${tokens.caioApp}`, "content-type": "audio/x-m4a" }, body: new Uint8Array(randomBytes(512)) }),
    );
    expect(await errorOf(sent)).toEqual({ status: 409, error: "e2e-required" });

    const { POST: share } = await import("@/app/compartilhar/route");
    const form = new FormData();
    form.set("audio", new File([new Uint8Array(randomBytes(512))], "memo.m4a", { type: "audio/x-m4a" }));
    const shared = await share(new Request(`${BASE}/compartilhar`, { method: "POST", headers: { "x-auth-request-email": caio.email, "sec-fetch-site": "same-origin" }, body: form }));
    expect(shared.status).toBe(303);
    expect(new URL(shared.headers.get("location") ?? "").searchParams.get("erro")).toBe("e2e-required");
    expect(await countMeetings()).toBe(before);
  });
});
