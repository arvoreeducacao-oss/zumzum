import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const BASE = "http://aveia.test";

describe.skipIf(!hasTestDatabase)("an outdated desktop app cannot start a new recording", () => {
  let database: TestDatabase;
  let token = "";
  const previousEnv = { ...process.env };

  const batch = async (userAgent: string, session: string, command: string) => {
    const { POST } = await import("@/app/api/app/captions/route");
    return POST(
      new Request(`${BASE}/api/app/captions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "user-agent": userAgent },
        body: JSON.stringify({ session, captions: true, inCall: true, lines: [], sentAt: Date.now(), command, title: "Planejamento", tab: 0, id: 1 }),
      }),
    );
  };

  const upload = async (userAgent: string) => {
    const { POST } = await import("@/app/api/app/recordings/route");
    return POST(new Request(`${BASE}/api/app/recordings`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "audio/mp4", "user-agent": userAgent }, body: new Uint8Array([0, 1, 2]) }));
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_TOKEN_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    const lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    token = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
  });

  beforeEach(() => {
    delete process.env.AVEIA_MIN_RECORDING_VERSION;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("lets any app start while no minimum is set", async () => {
    const response = await batch("aveia-desktop/0.4.10", "sessao-livre", "start");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { recording: boolean }).recording).toBe(true);
    expect((await batch("aveia-desktop/0.4.10", "sessao-livre", "stop")).status).toBe(200);
  });

  it("answers 426 to an old app starting, and lets a recording already running finish", async () => {
    const running = await batch("aveia-desktop/0.4.49", "sessao-em-curso", "start");
    expect(running.status).toBe(200);
    const { meetingId } = (await running.json()) as { meetingId: string };
    const countMeetings = async () => Number((await database.pool.query<{ count: string }>("SELECT count(*) FROM meetings")).rows[0]!.count);
    const before = await countMeetings();
    process.env.AVEIA_MIN_RECORDING_VERSION = "0.5.0";
    const refused = await batch("aveia-desktop/0.4.49", "sessao-nova", "start");
    expect(refused.status).toBe(426);
    expect(await refused.json()).toEqual({ error: "update-required", message: "Atualize o ZumZum para gravar uma reunião nova." });
    expect((await upload("aveia-desktop/0.4.49")).status).toBe(426);
    expect(await countMeetings()).toBe(before);
    const going = await batch("aveia-desktop/0.4.49", "sessao-em-curso", "lines");
    expect(going.status).toBe(200);
    expect(await going.json()).toMatchObject({ recording: true, meetingId });
    expect((await batch("aveia-desktop/0.4.49", "sessao-em-curso", "stop")).status).toBe(200);
  });

  it("keeps the desktop minimum away from uploads that do not come from the desktop app", async () => {
    process.env.AVEIA_MIN_RECORDING_VERSION = "0.5.0";
    expect((await upload("Shortcuts/3104 CFNetwork/3826 Darwin/24.2.0")).status).not.toBe(426);
  });

  it("lets an updated app start", async () => {
    process.env.AVEIA_MIN_RECORDING_VERSION = "0.5.0";
    const response = await batch("aveia-desktop/0.5.0", "sessao-atualizada", "start");
    expect(response.status).toBe(200);
    expect(((await response.json()) as { recording: boolean }).recording).toBe(true);
  });
});
