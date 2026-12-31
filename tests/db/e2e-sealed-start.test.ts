import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };

const BASE = "http://aveia.test";

function sealed(): string {
  return `e2e:v1:${randomBytes(64).toString("base64url")}`;
}

describe.skipIf(!hasTestDatabase)("the app starts a sealed recording in one step", () => {
  let database: TestDatabase;
  let lia: Person;
  let token = "";
  const previousEnv = { ...process.env };

  const e2e = (title = sealed()) => ({
    fields: { title },
    wraps: ["owner", "summary", "transcript"].map((kind) => ({ email: lia.email, kind, keyVersion: 1, wrap: randomBytes(80).toString("base64url") })),
  });

  const batch = async (session: string, command: string, extra: Record<string, unknown> = {}) => {
    const { POST } = await import("@/app/api/app/captions/route");
    return POST(
      new Request(`${BASE}/api/app/captions`, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}`, "user-agent": "aveia-desktop/0.9.0" },
        body: JSON.stringify({ session, captions: true, inCall: true, lines: [], sentAt: Date.now(), command, title: "Planejamento", tab: 0, id: 1, ...extra }),
      }),
    );
  };

  const errorOf = async (response: Response) => ({ status: response.status, error: ((await response.json()) as { error: string }).error });
  const countMeetings = async () => Number((await database.pool.query<{ count: string }>("SELECT count(*) FROM meetings")).rows[0]?.count ?? 0);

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

  it("creates the meeting, its sealed fields and the key wraps together, and keeps the open title out", async () => {
    const title = sealed();
    const started = await batch("sessao-cifrada", "start", { e2e: e2e(title) });
    expect(started.status).toBe(200);
    const { meetingId, recording, sealed: sealedAnswer } = (await started.json()) as { meetingId: string; recording: boolean; sealed: boolean };
    expect(recording).toBe(true);
    expect(sealedAnswer).toBe(true);
    const head = await database.pool.query<{ title: string; sealed_title: string }>(
      "SELECT m.title, e.sealed_fields ->> 'title' AS sealed_title FROM meetings m JOIN meeting_e2e e ON e.meeting_id = m.id WHERE m.id = $1",
      [meetingId],
    );
    expect(head.rows[0]?.sealed_title).toBe(title);
    expect(head.rows[0]?.title).toBe("");
    const wraps = await database.pool.query<{ kind: string }>("SELECT kind FROM meeting_key_wraps WHERE meeting_id = $1 ORDER BY kind", [meetingId]);
    expect(wraps.rows.map((row) => row.kind)).toEqual(["owner", "summary", "transcript"]);
    const again = await batch("sessao-cifrada", "start", { e2e: e2e() });
    expect(((await again.json()) as { meetingId: string }).meetingId).toBe(meetingId);
    expect(await errorOf(await batch("sessao-cifrada", "lines", { lines: [{ key: "a", speaker: "Lia", text: "texto aberto", ts: Date.now() }] }))).toEqual({ status: 409, error: "sealed" });
    const lines = await database.pool.query("SELECT 1 FROM transcript_lines WHERE meeting_id = $1", [meetingId]);
    expect(lines.rows).toHaveLength(0);
    expect((await batch("sessao-cifrada", "stop")).status).toBe(200);
  });

  it("never writes a server title on a sealed meeting", async () => {
    const started = await batch("sessao-sem-titulo", "start", { e2e: e2e() });
    const { meetingId } = (await started.json()) as { meetingId: string };
    const { updateMeetingFields } = await import("@/lib/meetings");
    const { nameUntitledMeeting } = await import("@/lib/notes/generate");
    await updateMeetingFields(database.pool, meetingId, { title: "Planejamento do trimestre" });
    expect(await nameUntitledMeeting(database.pool, meetingId, "Planejamento do trimestre")).toBe(false);
    await batch("sessao-sem-titulo", "beat", { title: "Planejamento do trimestre" });
    const head = await database.pool.query<{ title: string }>("SELECT title FROM meetings WHERE id = $1", [meetingId]);
    expect(head.rows[0]?.title).toBe("");
    expect((await batch("sessao-sem-titulo", "stop")).status).toBe(200);
  });

  it("creates nothing when the key wraps are refused", async () => {
    const before = await countMeetings();
    const noOwner = { fields: { title: sealed() }, wraps: [{ email: lia.email, kind: "summary", keyVersion: 1, wrap: randomBytes(80).toString("base64url") }] };
    expect(await errorOf(await batch("sessao-sem-dono", "start", { e2e: noOwner }))).toEqual({ status: 400, error: "owner-wrap-required" });
    const stale = { fields: {}, wraps: e2e().wraps.map((wrap) => ({ ...wrap, keyVersion: 2 })) };
    expect(await errorOf(await batch("sessao-velha", "start", { e2e: stale }))).toEqual({ status: 409, error: "stale-key" });
    expect(await countMeetings()).toBe(before);
  });

  it("takes the key only on a fresh start", async () => {
    expect(await errorOf(await batch("sessao-x", "stop", { e2e: e2e() }))).toEqual({ status: 400, error: "e2e-only-on-start" });
    expect(await errorOf(await batch("sessao-x", "start", { e2e: e2e(), continueMeetingId: "m_qualquer" }))).toEqual({ status: 400, error: "e2e-no-continue" });
  });

  it("refuses to seal a session that is already recording in the open", async () => {
    process.env.AVEIA_E2E = "off";
    const open = await batch("sessao-aberta", "start");
    expect(open.status).toBe(200);
    expect(((await open.json()) as { sealed?: boolean }).sealed).toBeUndefined();
    process.env.AVEIA_E2E = "on";
    const before = await countMeetings();
    expect(await errorOf(await batch("sessao-aberta", "start", { e2e: e2e() }))).toEqual({ status: 409, error: "recording-open" });
    expect(await countMeetings()).toBe(before);
    expect((await batch("sessao-aberta", "stop")).status).toBe(200);
  });

  it("never opens a meeting in the open for an account that records sealed", async () => {
    const before = await countMeetings();
    expect(await errorOf(await batch("sessao-sem-cifra", "start"))).toEqual({ status: 409, error: "e2e-required" });
    expect(await errorOf(await batch("sessao-sem-cifra", "start", { title: "Reunião no computador" }))).toEqual({ status: 409, error: "e2e-required" });
    expect(await countMeetings()).toBe(before);
  });

  it("continues a sealed meeting without the key field, and never an open one", async () => {
    const started = await batch("sessao-primeira", "start", { e2e: e2e() });
    const { meetingId } = (await started.json()) as { meetingId: string };
    expect((await batch("sessao-primeira", "stop")).status).toBe(200);
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [meetingId]);
    const firstStart = (await database.pool.query<{ started_at: Date }>("SELECT started_at FROM meetings WHERE id = $1", [meetingId])).rows[0]!.started_at.getTime();
    const continued = await batch("sessao-segunda", "start", { continueMeetingId: meetingId });
    expect(continued.status).toBe(200);
    expect((await continued.json()) as { meetingId: string; sealed: boolean }).toMatchObject({ meetingId, sealed: true, meetingStartedAt: firstStart });
    expect((await batch("sessao-segunda", "stop")).status).toBe(200);
    const resumed = await database.pool.query<{ resumed: number }>("SELECT cardinality(resumed_at) AS resumed FROM meetings WHERE id = $1", [meetingId]);
    expect(resumed.rows[0]?.resumed).toBe(1);

    process.env.AVEIA_E2E = "off";
    const open = await batch("sessao-antiga", "start");
    const openId = ((await open.json()) as { meetingId: string }).meetingId;
    expect((await batch("sessao-antiga", "stop")).status).toBe(200);
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [openId]);
    process.env.AVEIA_E2E = "on";
    const before = await countMeetings();
    expect(await errorOf(await batch("sessao-continua", "start", { continueMeetingId: openId }))).toEqual({ status: 409, error: "continue-not-sealed" });
    expect(await countMeetings()).toBe(before);
    const reopened = await database.pool.query<{ state: string }>("SELECT state FROM meetings WHERE id = $1", [openId]);
    expect(reopened.rows[0]?.state).not.toBe("recording");
  });

  it("refuses to continue a sealed meeting from another day or one whose note is still being written", async () => {
    const yesterday = await batch("sessao-ontem", "start", { e2e: e2e() });
    const yesterdayId = ((await yesterday.json()) as { meetingId: string }).meetingId;
    expect((await batch("sessao-ontem", "stop")).status).toBe(200);
    await database.pool.query("UPDATE meetings SET state = 'ready', started_at = started_at - interval '1 day' WHERE id = $1", [yesterdayId]);
    expect(await errorOf(await batch("sessao-ontem-volta", "start", { continueMeetingId: yesterdayId }))).toEqual({ status: 409, error: "continue-other-day" });
    const writing = await batch("sessao-escrevendo", "start", { e2e: e2e() });
    const writingId = ((await writing.json()) as { meetingId: string }).meetingId;
    expect((await batch("sessao-escrevendo", "stop")).status).toBe(200);
    await expect.poll(async () => (await database.pool.query<{ state: string }>("SELECT state FROM meetings WHERE id = $1", [writingId])).rows[0]?.state).toBe("ready");
    await database.pool.query("UPDATE meetings SET state = 'summarizing' WHERE id = $1", [writingId]);
    expect(await errorOf(await batch("sessao-escrevendo-volta", "start", { continueMeetingId: writingId }))).toEqual({ status: 409, error: "continue-not-ready" });
    const states = await database.pool.query<{ state: string }>("SELECT state FROM meetings WHERE id = ANY($1::text[]) ORDER BY state", [[yesterdayId, writingId]]);
    expect(states.rows.map((row) => row.state)).toEqual(["ready", "summarizing"]);
  });

  it("does not know the key field while the flag is off", async () => {
    process.env.AVEIA_E2E = "off";
    const before = await countMeetings();
    expect((await batch("sessao-desligada", "start", { e2e: e2e() })).status).toBe(404);
    expect(await countMeetings()).toBe(before);
  });
});
