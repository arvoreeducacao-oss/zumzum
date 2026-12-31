import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMeeting, endMeeting } from "@/lib/meetings";
import { ownRecordingInstead } from "@/lib/own-recording";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; token: string };

const BASE = "http://aveia.test";
const ROOM = "two-copies";
const MINUTE = 60_000;

describe.skipIf(!hasTestDatabase)("the copy of someone else that does not open leads to your own recording", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let t0 = 0;
  const previousEnv = { ...process.env };
  const at = (minutes: number) => new Date(t0 + minutes * MINUTE);

  const person = async (email: string, name: string): Promise<Person> => {
    const user = await insertUser(database.pool, email, name);
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [user.id, randomBytes(64), randomBytes(64)]);
    return { ...user, token: (await createDeviceToken(database.pool, user.id, `Mac de ${name}`, "app")).token };
  };

  const giveKey = (meetingId: string, who: Person, kind = "summary") =>
    database.pool.query("INSERT INTO meeting_key_wraps (meeting_id, kind, user_id, key_version, wrap) VALUES ($1, $2, $3, 1, $4)", [meetingId, kind, who.id, randomBytes(80)]);

  const recording = async (who: Person, from: number, to: number, room = ROOM) => {
    await database.pool.query(
      "INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, participant_id, started_at, ended_at) VALUES ($1, $2, $3, 'Someone', '', $4, $5)",
      [who.id, `${who.id}-${room}-${from}`, room, at(from), at(to)],
    );
    const id = await createMeeting(database.pool, { ownerId: who.id, title: "", source: "app", extRoomId: `app:${randomBytes(6).toString("hex")}`, now: at(from) });
    await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [id]);
    await giveKey(id, who);
    await endMeeting(database.pool, id, "stopped", at(to));
    return id;
  };

  const shareWith = async (meetingId: string, who: Person) => {
    await database.pool.query("UPDATE meetings SET visibility = 'people' WHERE id = $1", [meetingId]);
    await database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, $2)", [meetingId, who.email]);
  };

  const noteInTheApp = async (who: Person, id: string) => {
    const { GET } = await import("@/app/api/app/meetings/[id]/note/route");
    const response = await GET(new Request(`${BASE}/api/app/meetings/${id}/note`, { headers: { authorization: `Bearer ${who.token}` } }), { params: Promise.resolve({ id }) });
    expect(response.status).toBe(200);
    return (await response.json()) as { meeting: { id: string; mergedInto: string | null } };
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_E2E = "on";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await person("lia.moreira@exemplo.com", "Lia Moreira");
    caio = await person("caio.tavares@exemplo.com", "Caio Tavares");
  });

  beforeEach(async () => {
    t0 = Date.now() - 60 * MINUTE;
    await database.pool.query("UPDATE meetings SET deleted_at = now(), capture_of = NULL WHERE deleted_at IS NULL");
    await database.pool.query("DELETE FROM speaker_turns");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("the app opens the recording of the viewer in place of the shared copy without a key", async () => {
    const liaId = await recording(lia, 6, 33);
    const caioId = await recording(caio, 0, 33);
    await shareWith(liaId, caio);
    expect((await noteInTheApp(caio, liaId)).meeting).toMatchObject({ id: liaId, mergedInto: caioId });
    expect((await noteInTheApp(caio, caioId)).meeting.mergedInto).toBeNull();
    expect((await noteInTheApp(lia, liaId)).meeting.mergedInto).toBeNull();
  });

  it("the shared copy opens as usual once its key arrives", async () => {
    const liaId = await recording(lia, 6, 33);
    const caioId = await recording(caio, 0, 33);
    await shareWith(liaId, caio);
    await giveKey(liaId, caio, "transcript");
    expect((await noteInTheApp(caio, liaId)).meeting.mergedInto).toBe(caioId);
    await giveKey(liaId, caio);
    expect((await noteInTheApp(caio, liaId)).meeting.mergedInto).toBeNull();
  });

  it("a copy marked as part of the other one is found even without the call turns", async () => {
    const liaId = await recording(lia, 6, 33);
    const caioId = await recording(caio, 0, 33);
    await database.pool.query("UPDATE meetings SET capture_of = $2 WHERE id = $1", [caioId, liaId]);
    await database.pool.query("DELETE FROM speaker_turns");
    expect(await ownRecordingInstead(database.pool, liaId, caio.id)).toBe(caioId);
    expect(await ownRecordingInstead(database.pool, caioId, lia.id)).toBe(liaId);
  });

  it("nobody is sent to a recording of another call, to a deleted one or to one that was never made", async () => {
    const liaId = await recording(lia, 0, 30);
    expect(await ownRecordingInstead(database.pool, liaId, caio.id)).toBeNull();
    await recording(caio, 0, 4, "another-call");
    expect(await ownRecordingInstead(database.pool, liaId, caio.id)).toBeNull();
    const earlier = await recording(caio, -40, -10);
    expect(await ownRecordingInstead(database.pool, liaId, caio.id)).toBeNull();
    const same = await recording(caio, 5, 30);
    expect(await ownRecordingInstead(database.pool, liaId, caio.id)).toBe(same);
    await database.pool.query("UPDATE meetings SET deleted_at = now() WHERE id = ANY($1::text[])", [[same, earlier]]);
    expect(await ownRecordingInstead(database.pool, liaId, caio.id)).toBeNull();
  });
});
