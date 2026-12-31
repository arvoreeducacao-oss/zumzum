import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMeeting, endMeeting } from "@/lib/meetings";
import { createDeviceToken } from "@/lib/users";
import { sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; token: string };
type Taker = { meetingId: string; email: string; keyVersion: number; windows: { from: number; to: number }[] };
type Answer = { status: number; body: { step?: string; siblings?: Taker[]; delivery?: { fromMeetingId: string }; error?: string } };

const BASE = "http://aveia.test";
const ROOM = "one-tran-script";
const MINUTE = 60_000;

const bytes = (size: number) => randomBytes(size).toString("base64url");

describe.skipIf(!hasTestDatabase)("one transcription per call, one meeting per person", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let bia: Person;
  let guest: Person;
  let t0 = 0;
  const previousEnv = { ...process.env };
  const at = (minutes: number) => new Date(t0 + minutes * MINUTE);

  const person = async (email: string, name: string): Promise<Person> => {
    const user = await insertUser(database.pool, email, name);
    const token = (await createDeviceToken(database.pool, user.id, `Mac de ${name}`, "app")).token;
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [user.id, randomBytes(64), randomBytes(64)]);
    return { ...user, token };
  };

  const step = async (who: Person, id: string, body: Record<string, unknown> = {}): Promise<Answer> => {
    const { POST } = await import("@/app/api/app/e2e/meetings/[id]/capture/route");
    const response = await POST(
      new Request(`${BASE}/api/app/e2e/meetings/${id}/capture`, {
        method: "POST",
        headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" },
        body: JSON.stringify({ heldTab: true, oneMeeting: true, sharedCall: true, ...body }),
      }),
      { params: Promise.resolve({ id }) },
    );
    return { status: response.status, body: await response.json() };
  };

  const takers = async (who: Person, id: string) => (await step(who, id, { delivering: true })).body.siblings!;

  const deliver = async (who: Person, chosenId: string, meetingId: string, keyVersion = 1) => {
    const { PUT } = await import("@/app/api/app/e2e/meetings/[id]/capture/deliveries/route");
    const response = await PUT(
      new Request(`${BASE}/api/app/e2e/meetings/${chosenId}/capture/deliveries`, {
        method: "PUT",
        headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" },
        body: JSON.stringify({ meetingId, keyVersion, wrap: bytes(80), sealed: `e2e:v1:${bytes(96)}`, signature: bytes(64) }),
      }),
      { params: Promise.resolve({ id: chosenId }) },
    );
    return { status: response.status, body: (await response.json()) as { error?: string } };
  };

  const pending = async (who: Person) => {
    const { GET } = await import("@/app/api/app/e2e/captures/route");
    const response = await GET(new Request(`${BASE}/api/app/e2e/captures`, { headers: { authorization: `Bearer ${who.token}` } }), { params: Promise.resolve({}) });
    return ((await response.json()) as { deliveries: { meetingId: string }[] }).deliveries.map((one) => one.meetingId);
  };

  const row = async (id: string) =>
    (await database.pool.query<{ state: string; ended_reason: string | null; capture_of: string | null }>("SELECT state, ended_reason, capture_of FROM meetings WHERE id = $1", [id])).rows[0]!;

  const recording = async (who: Person, from: number) => {
    await database.pool.query(
      "INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, participant_id, started_at, ended_at) VALUES ($1, $2, $3, 'Someone', '', $4, $5)",
      [who.id, `${who.id}-${from}`, ROOM, at(from), at(60)],
    );
    await sealWrittenRows(database.pool, { userId: who.id });
    const id = await createMeeting(database.pool, { ownerId: who.id, title: "", source: "app", extRoomId: `app:${randomBytes(6).toString("hex")}`, now: at(from) });
    await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [id]);
    await database.pool.query("UPDATE meetings SET last_beat_at = now() WHERE id = $1", [id]);
    return id;
  };

  const stop = (id: string, minute: number) => endMeeting(database.pool, id, "receiving-app-audio", at(minute));
  const silence = (id: string) => database.pool.query("UPDATE meetings SET updated_at = now() - interval '4 minutes' WHERE id = $1", [id]);

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com,outra.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_LIVE_TRANSCRIPTION;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await person("lia.moreira@exemplo.com", "Lia Moreira");
    caio = await person("caio.tavares@exemplo.com", "Caio Tavares");
    bia = await person("bia.prado@exemplo.com", "Bia Prado");
    guest = await person("rui.nunes@outra.com", "Rui Nunes");
  });

  beforeEach(async () => {
    process.env.AVEIA_E2E = "on";
    delete process.env.AVEIA_ONE_MEETING_PER_CALL;
    t0 = Date.now() - 41 * MINUTE;
    await database.pool.query("DELETE FROM speaker_turns");
    await database.pool.query("UPDATE meetings SET deleted_at = now(), capture_of = NULL WHERE deleted_at IS NULL");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("who stops first transcribes at once and hands the text to who is still recording, limited to that person's own time", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 10);
    await stop(liaId, 38);
    expect((await step(lia, liaId)).body).toEqual({ step: "transcribe", siblings: [] });
    const found = await takers(lia, liaId);
    expect(found).toEqual([{ meetingId: caioId, email: caio.email, keyVersion: 1, windows: [{ from: at(10).getTime(), to: expect.any(Number) }] }]);
    expect(await deliver(lia, liaId, caioId)).toMatchObject({ status: 200 });
    expect(await pending(caio)).toEqual([]);
    expect((await step(lia, liaId, { done: true })).body).toEqual({ step: "done" });
    expect(await row(caioId)).toMatchObject({ state: "recording", capture_of: null });
    await stop(caioId, 40);
    expect(await step(caio, caioId)).toMatchObject({ status: 200, body: { step: "import", delivery: { fromMeetingId: liaId } } });
    expect(await pending(caio)).toEqual([]);
    expect((await step(caio, caioId, { done: true })).body).toEqual({ step: "done" });
    expect(await row(caioId)).toMatchObject({ state: "ready" });
  });

  it("two people who stop together share one transcription: the second waits, receives it and is marked as part of the first", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 5);
    await stop(liaId, 40);
    await stop(caioId, 40);
    expect((await step(lia, liaId)).body.step).toBe("transcribe");
    expect((await step(caio, caioId)).body).toEqual({ step: "wait" });
    expect(await row(caioId)).toEqual({ state: "summarizing", ended_reason: "waiting-capture", capture_of: liaId });
    expect((await takers(lia, liaId)).map((one) => one.meetingId)).toEqual([caioId]);
    await deliver(lia, liaId, caioId);
    await step(lia, liaId, { done: true });
    expect((await step(caio, caioId)).body.step).toBe("import");
    expect(await row(caioId)).toMatchObject({ ended_reason: "capturing", capture_of: liaId });
  });

  it("nobody depends on a computer that went silent or finished without handing the text", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 0);
    const biaId = await recording(bia, 0);
    for (const id of [liaId, caioId, biaId]) await stop(id, 40);
    await step(lia, liaId);
    expect((await step(caio, caioId)).body.step).toBe("wait");
    expect((await step(bia, biaId)).body.step).toBe("wait");
    await silence(liaId);
    expect((await step(caio, caioId)).body).toEqual({ step: "transcribe", siblings: [] });
    expect((await step(bia, biaId)).body.step).toBe("wait");
    expect(await row(biaId)).toMatchObject({ capture_of: caioId });
    await step(caio, caioId, { done: true });
    expect((await step(bia, biaId)).body).toEqual({ step: "transcribe", siblings: [] });
  });

  it("a text that covers less than half of a recording is not used", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 0);
    await stop(liaId, 5);
    await step(lia, liaId);
    expect(await takers(lia, liaId)).toEqual([]);
    expect(await deliver(lia, liaId, caioId)).toMatchObject({ status: 409, body: { error: "not-waiting" } });
    await step(lia, liaId, { done: true });
    await stop(caioId, 40);
    expect((await step(caio, caioId)).body).toEqual({ step: "transcribe", siblings: [] });
  });

  it("a longer text replaces a shorter one and never the other way around", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 0);
    const biaId = await recording(bia, 0);
    await stop(liaId, 25);
    await step(lia, liaId);
    expect((await takers(lia, liaId)).map((one) => one.meetingId).sort()).toEqual([caioId, biaId].sort());
    await deliver(lia, liaId, caioId);
    await deliver(lia, liaId, biaId);
    await stop(caioId, 35);
    expect((await step(caio, caioId)).body).toMatchObject({ step: "import", delivery: { fromMeetingId: liaId } });
    expect((await takers(caio, caioId)).map((one) => one.meetingId)).toEqual([biaId]);
    expect(await deliver(caio, caioId, biaId)).toMatchObject({ status: 200 });
    expect(await takers(lia, liaId)).toEqual([]);
    expect(await deliver(lia, liaId, biaId)).toMatchObject({ status: 409 });
    await stop(biaId, 40);
    await step(caio, caioId, { done: true });
    expect((await step(bia, biaId)).body).toMatchObject({ step: "import", delivery: { fromMeetingId: caioId } });
  });

  it("only a computer that kept the sound of the call transcribes for the others", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 0);
    await stop(liaId, 40);
    await stop(caioId, 40);
    await step(lia, liaId, { heldTab: false });
    expect((await step(lia, liaId, { heldTab: false, delivering: true })).body).toEqual({ step: "transcribe", siblings: [] });
    expect((await step(caio, caioId)).body).toEqual({ step: "transcribe", siblings: [] });
  });

  it("an app that does not share, another company and another person's meeting stay out", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 0);
    const guestId = await recording(guest, 0);
    await stop(liaId, 40);
    expect((await step(lia, liaId, { sharedCall: false })).body).toEqual({ step: "transcribe", siblings: [] });
    await stop(caioId, 40);
    expect((await step(caio, caioId)).body).toEqual({ step: "transcribe", siblings: [] });
    expect(await takers(caio, caioId)).toEqual([]);
    expect(await deliver(caio, caioId, guestId)).toMatchObject({ status: 409 });
    await stop(guestId, 40);
    expect((await step(guest, guestId)).body).toEqual({ step: "transcribe", siblings: [] });
    expect(await step(guest, liaId)).toMatchObject({ status: 404 });
    const running = await recording(bia, 0);
    expect(await step(bia, running)).toMatchObject({ status: 409, body: { error: "still-recording" } });
  });
});
