import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Times = { started_at: Date; ended_at: Date | null; seconds: number };

const BASE = "http://aveia.test";
const MINUTE = 60 * 1000;

describe.skipIf(!hasTestDatabase)("audio kept on the computer keeps the hour it was recorded", () => {
  let database: TestDatabase;
  let lia: Person;
  let token = "";
  const previousEnv = { ...process.env };

  const batch = async (session: string, command: string, extra: Record<string, unknown> = {}) => {
    const { POST } = await import("@/app/api/app/captions/route");
    const response = await POST(
      new Request(`${BASE}/api/app/captions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "user-agent": "aveia-desktop/0.9.0" },
        body: JSON.stringify({ session, captions: true, inCall: true, lines: [], sentAt: Date.now(), command, title: "Planejamento", tab: 0, id: 1, ...extra }),
      }),
    );
    expect(response.status).toBe(200);
    return (await response.json()) as { meetingId: string };
  };

  const timesOf = async (id: string) => (await database.pool.query<Times>("SELECT started_at, ended_at, seconds FROM meetings WHERE id = $1", [id])).rows[0]!;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_TOKEN_KEY;
    delete process.env.AVEIA_MIN_RECORDING_VERSION;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    token = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("opens and closes a plain note at the hours the audio covers", async () => {
    process.env.AVEIA_E2E = "off";
    const from = Date.now() - 65 * MINUTE;
    const to = from + 33 * MINUTE;
    const { meetingId } = await batch("guardado1234", "start", { recordedAt: from });
    await batch("guardado1234", "stop", { recordedAt: to });
    const times = await timesOf(meetingId);
    expect(times.started_at.getTime()).toBe(from);
    expect(times.ended_at?.getTime()).toBe(to);
    expect(times.seconds).toBe(33 * 60);
  });

  it("opens a sealed note at the hour the audio started", async () => {
    process.env.AVEIA_E2E = "on";
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [lia.id, randomBytes(64), randomBytes(64)]);
    const from = Date.now() - 40 * MINUTE;
    const e2e = {
      fields: { title: `e2e:v1:${randomBytes(64).toString("base64url")}` },
      wraps: ["owner", "summary", "transcript"].map((kind) => ({ email: lia.email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") })),
    };
    const { meetingId } = await batch("cifrado12345", "start", { e2e, recordedAt: from });
    await batch("cifrado12345", "stop", { recordedAt: from + 12 * MINUTE });
    const times = await timesOf(meetingId);
    expect(times.started_at.getTime()).toBe(from);
    expect(times.seconds).toBe(12 * 60);
  });

  it("ignores a recording hour from the future or too far in the past", async () => {
    process.env.AVEIA_E2E = "off";
    const before = Date.now();
    const { meetingId } = await batch("velho1234567", "start", { title: "Velho", recordedAt: before - 30 * 24 * 60 * MINUTE });
    const future = await batch("futuro123456", "start", { title: "Futuro", recordedAt: before + 60 * MINUTE });
    expect((await timesOf(meetingId)).started_at.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect((await timesOf(future.meetingId)).started_at.getTime()).toBeLessThanOrEqual(Date.now());
  });
});
