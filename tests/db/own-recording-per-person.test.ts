import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMeeting, endMeeting } from "@/lib/meetings";
import { createDeviceToken } from "@/lib/users";
import { sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; token: string };

const BASE = "http://aveia.test";
const ROOM = "own-reco-rding";
const MINUTE = 60_000;
const ALONE = { status: 200, body: { step: "transcribe", siblings: [] } };

describe.skipIf(!hasTestDatabase)("each person who records keeps their own meeting", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let t0 = 0;
  const previousEnv = { ...process.env };
  const at = (minutes: number) => new Date(t0 + minutes * MINUTE);

  const person = async (email: string, name: string): Promise<Person> => {
    const user = await insertUser(database.pool, email, name);
    const token = (await createDeviceToken(database.pool, user.id, `Mac de ${name}`, "app")).token;
    return { ...user, token };
  };

  const step = async (who: Person, id: string, body: Record<string, unknown> = { heldTab: true, oneMeeting: true }) => {
    const { POST } = await import("@/app/api/app/e2e/meetings/[id]/capture/route");
    const response = await POST(
      new Request(`${BASE}/api/app/e2e/meetings/${id}/capture`, { method: "POST", headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ id }) },
    );
    return { status: response.status, body: await response.json() };
  };

  const row = async (id: string) =>
    (
      await database.pool.query<{ state: string; capture_of: string | null; merged_into: string | null; deleted: boolean; visibility: string }>(
        "SELECT state, capture_of, merged_into, deleted_at IS NOT NULL AS deleted, visibility FROM meetings WHERE id = $1",
        [id],
      )
    ).rows[0]!;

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

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_LIVE_TRANSCRIPTION;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await person("lia.moreira@exemplo.com", "Lia Moreira");
    caio = await person("caio.tavares@exemplo.com", "Caio Tavares");
  });

  beforeEach(async () => {
    process.env.AVEIA_E2E = "on";
    delete process.env.AVEIA_ONE_MEETING_PER_CALL;
    t0 = Date.now() - 60 * MINUTE;
    await database.pool.query("DELETE FROM speaker_turns");
    await database.pool.query("UPDATE meetings SET deleted_at = now(), capture_of = NULL WHERE deleted_at IS NULL");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("who joined first and who joined later both keep a private meeting of their own, stopping at the same second", async () => {
    const liaId = await recording(lia, 6);
    const caioId = await recording(caio, 0);
    await stop(liaId, 33);
    await stop(caioId, 33);
    expect(await step(lia, liaId)).toEqual(ALONE);
    expect(await step(caio, caioId)).toEqual(ALONE);
    expect(await step(lia, liaId)).toEqual(ALONE);
    expect((await step(caio, caioId, { done: true })).body).toEqual({ step: "done" });
    expect((await step(lia, liaId, { done: true })).body).toEqual({ step: "done" });
    for (const id of [liaId, caioId]) expect(await row(id)).toEqual({ state: "ready", capture_of: null, merged_into: null, deleted: false, visibility: "private" });
  });

  it("nobody waits for a person who is still recording", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 0);
    await stop(caioId, 20);
    expect(await step(caio, caioId)).toEqual(ALONE);
    expect(await row(liaId)).toMatchObject({ state: "recording", capture_of: null });
  });

  it("a recording fully covered by another one is marked as part of it, so the call leaves the app once", async () => {
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 5);
    await stop(liaId, 40);
    await stop(caioId, 40);
    expect(await step(lia, liaId)).toEqual(ALONE);
    expect(await step(caio, caioId)).toEqual(ALONE);
    expect(await row(caioId)).toMatchObject({ capture_of: liaId, merged_into: null, deleted: false });
    expect(await step(lia, liaId)).toEqual(ALONE);
    expect(await row(liaId)).toMatchObject({ capture_of: null });
  });

  it("a recording that was waiting for another one when the joining was turned off goes on by itself", async () => {
    process.env.AVEIA_ONE_MEETING_PER_CALL = "on";
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 0);
    await stop(caioId, 30);
    expect((await step(caio, caioId)).body).toEqual({ step: "wait" });
    delete process.env.AVEIA_ONE_MEETING_PER_CALL;
    expect(await step(caio, caioId)).toEqual(ALONE);
    await stop(liaId, 40);
    expect(await step(lia, liaId)).toEqual(ALONE);
    expect(await row(liaId)).toMatchObject({ capture_of: null });
  });

  it("refuses a recording that is still running and one that belongs to someone else", async () => {
    const liaId = await recording(lia, 0);
    expect(await step(lia, liaId)).toMatchObject({ status: 409, body: { error: "still-recording" } });
    expect(await step(caio, liaId)).toMatchObject({ status: 404 });
  });
});
