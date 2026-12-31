import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { audioRequestOf, forwardMeetingTranscript, pendingSealedForColmeia, resendBatchSize, retryColmeiaDeliveries, sendQueuedColmeiaDeliveries, type ColmeiaDeps } from "@/lib/colmeia";
import { configuredResend, planColmeiaResend, queueColmeiaResend, startConfiguredResend } from "@/lib/colmeia-resend";
import { newMeetingId } from "@/lib/ids";
import { upsertCaptionLines } from "@/lib/meetings";
import { assignSpeaker } from "@/lib/meeting-speakers";
import { generateNotesForMeeting } from "@/lib/notes/generate";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Sent = { url: string; headers: Record<string, string>; body: Record<string, unknown> };

const TOKEN = `colmeia-inbound-${randomBytes(24).toString("hex")}`;
const ACCESS_ID = `access-id-${randomBytes(8).toString("hex")}`;
const ACCESS_SECRET = `access-secret-${randomBytes(24).toString("hex")}`;
const HOOK = "https://colmeia.exemplo.com/hooks/conversations";
const SPOKEN = "combinamos revisar a meta do trimestre";

const ENV = {
  AVEIA_COLMEIA: "on",
  COLMEIA_HOOK_URL: HOOK,
  COLMEIA_INBOUND_TOKEN: TOKEN,
  COLMEIA_ACCESS_CLIENT_ID: ACCESS_ID,
  COLMEIA_ACCESS_CLIENT_SECRET: ACCESS_SECRET,
  ALLOWED_DOMAINS: "exemplo.com",
  AVEIA_PUBLIC_URL: "https://zumzum.exemplo.com",
};

const MODULES = {
  pending: () => import("@/app/api/app/e2e/colmeia/pending/route"),
  send: () => import("@/app/api/app/e2e/meetings/[id]/colmeia/route"),
} as const;

function fakeColmeia(status = 200, answer: Record<string, unknown> = { status: status === 200 ? "stored" : "error" }) {
  const sent: Sent[] = [];
  const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    sent.push({
      url: String(input),
      headers: Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>).map(([key, value]) => [key.toLowerCase(), value])),
      body: JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>,
    });
    return new Response(JSON.stringify(answer), { status, headers: { "content-type": "application/json" } });
  });
  return { sent, fetcher: fetcher as unknown as typeof fetch, calls: () => fetcher.mock.calls.length };
}

describe.skipIf(!hasTestDatabase)("ZumZum forwards each meeting transcript to Colmeia", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let appToken = "";
  const previousEnv = { ...process.env };
  const logged: string[] = [];

  const noCalendar: ColmeiaDeps["attendees"] = async () => [];

  async function meeting(owner: Person, options: { invitees?: string[]; lines?: boolean; captureOf?: string } = {}): Promise<string> {
    const id = newMeetingId();
    await database.pool.query(
      `INSERT INTO meetings (id, owner_id, title, state, source, visibility, started_at, ended_at, seconds, capture_of)
       VALUES ($1, $2, '1:1 semanal', 'ready', 'audio', 'private', now() - interval '40 minutes', now() - interval '10 minutes', 1800, $3)`,
      [id, owner.id, options.captureOf ?? null],
    );
    for (const email of options.invitees ?? []) {
      await database.pool.query("INSERT INTO meeting_participants (meeting_id, email, name) VALUES ($1, $2, $3)", [id, email, email.split("@")[0]]);
    }
    if (options.lines !== false) {
      await upsertCaptionLines(database.pool, id, [
        { key: "a", speaker: "Lia Moreira", text: SPOKEN, seenAt: Date.now() - 1_000_000 },
        { key: "b", speaker: "Caio Tavares", text: "fechado, mando na sexta", seenAt: Date.now() - 999_000 },
      ]);
    }
    return id;
  }

  async function seal(id: string): Promise<void> {
    await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [id]);
    await database.pool.query("DELETE FROM transcript_lines WHERE meeting_id = $1", [id]);
  }

  async function delivery(id: string): Promise<{ state: string; attempts: number } | null> {
    const found = await database.pool.query<{ state: string; attempts: number }>("SELECT state, attempts FROM colmeia_deliveries WHERE meeting_id = $1", [id]);
    return found.rows[0] ?? null;
  }

  async function call(name: keyof typeof MODULES, method: string, params: Record<string, string> = {}, body?: unknown): Promise<Response> {
    const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
    const init: RequestInit = { method, headers: { authorization: `Bearer ${appToken}`, "content-type": "application/json" } };
    if (body !== undefined) init.body = JSON.stringify(body);
    return handler(new Request(`http://zumzum.test/api/app/e2e/${name}`, init), { params: Promise.resolve(params) });
  }

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    appToken = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
  });

  beforeEach(() => {
    Object.assign(process.env, ENV);
    logged.length = 0;
    const keep = (...parts: unknown[]) => {
      logged.push(parts.map((part) => (part instanceof Error ? `${part.name} ${part.message} ${part.stack ?? ""}` : String(part))).join(" "));
    };
    vi.spyOn(console, "log").mockImplementation(keep);
    vi.spyOn(console, "error").mockImplementation(keep);
    vi.spyOn(console, "warn").mockImplementation(keep);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    expect(logged.join("\n")).not.toContain(SPOKEN);
    expect(logged.join("\n")).not.toContain(TOKEN);
    expect(logged.join("\n")).not.toContain(ACCESS_SECRET);
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("sends nothing while AVEIA_COLMEIA is off", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    const colmeia = fakeColmeia();
    expect(await forwardMeetingTranscript(database.pool, id, { env: { ...ENV, AVEIA_COLMEIA: "off" }, fetcher: colmeia.fetcher, attendees: noCalendar })).toBe("off");
    expect(colmeia.calls()).toBe(0);
    expect(await delivery(id)).toBeNull();
  });

  it("posts the plain transcript with the bearer token and the Access headers, once", async () => {
    const id = await meeting(lia, { invitees: [caio.email, "convidada@fora.com"] });
    const colmeia = fakeColmeia();
    const deps = { env: ENV, fetcher: colmeia.fetcher, attendees: noCalendar };
    expect(await forwardMeetingTranscript(database.pool, id, deps)).toBe("sent");
    expect(colmeia.sent).toHaveLength(1);
    const [request] = colmeia.sent;
    expect(request!.url).toBe(HOOK);
    expect(request!.headers.authorization).toBe(`Bearer ${TOKEN}`);
    expect(request!.headers["cf-access-client-id"]).toBe(ACCESS_ID);
    expect(request!.headers["cf-access-client-secret"]).toBe(ACCESS_SECRET);
    expect(request!.body).toMatchObject({ source: "zumzum", externalId: id, channel: "meeting", minutes: 30, link: `https://zumzum.exemplo.com/n/${id}` });
    expect([...(request!.body.participants as string[])].sort()).toEqual([caio.email, lia.email]);
    expect(request!.body.transcript).toContain(SPOKEN);
    expect(await delivery(id)).toEqual({ state: "sent", attempts: 1 });

    expect(await forwardMeetingTranscript(database.pool, id, deps)).toBe("busy");
    expect(await retryColmeiaDeliveries(database.pool, deps)).toBe(0);
    expect(colmeia.calls()).toBe(1);
  });

  it("records once that Colmeia asked to keep the audio, and nothing when it did not", async () => {
    const asked = await meeting(lia, { invitees: [caio.email] });
    expect(await forwardMeetingTranscript(database.pool, asked, { env: ENV, fetcher: fakeColmeia(200, { status: "stored", keepAudio: true }).fetcher, attendees: noCalendar })).toBe("sent");
    const request = await audioRequestOf(database.pool, asked);
    expect(request?.state).toBe("requested");
    await database.pool.query("UPDATE colmeia_deliveries SET state = 'failed', updated_at = now() - interval '1 day' WHERE meeting_id = $1", [asked]);
    expect(await forwardMeetingTranscript(database.pool, asked, { env: ENV, fetcher: fakeColmeia(200, { keepAudio: true }).fetcher, attendees: noCalendar })).toBe("sent");
    expect((await audioRequestOf(database.pool, asked))?.requestedAt).toEqual(request?.requestedAt);
    expect(logged.filter((line) => line.includes("audio requested"))).toHaveLength(1);

    const plain = await meeting(lia, { invitees: [caio.email] });
    expect(await forwardMeetingTranscript(database.pool, plain, { env: ENV, fetcher: fakeColmeia().fetcher, attendees: noCalendar })).toBe("sent");
    expect(await audioRequestOf(database.pool, plain)).toBeNull();
  });

  it("sends each line with the e-mail of the company person linked to its speaker", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    await assignSpeaker(database.pool, id, lia.id, { from: "Lia Moreira", name: "Lia Moreira", userId: lia.id, email: lia.email });
    await assignSpeaker(database.pool, id, lia.id, { from: "Caio Tavares", name: "Caio Tavares", userId: null, email: "caio.pessoal@exemplo.com" });
    const colmeia = fakeColmeia();
    expect(await forwardMeetingTranscript(database.pool, id, { env: ENV, fetcher: colmeia.fetcher, attendees: noCalendar })).toBe("sent");
    const lines = colmeia.sent[0]!.body.lines as Record<string, unknown>[];
    expect(lines).toHaveLength(2);
    expect(lines[0]).toEqual({ speaker: "Lia Moreira", email: lia.email, at: expect.any(String), text: SPOKEN });
    expect(lines[1]).toEqual({ speaker: "Caio Tavares", at: expect.any(String), text: "fechado, mando na sexta" });
    expect(Date.parse(lines[0]!.at as string)).toBeLessThan(Date.parse(lines[1]!.at as string));
    expect(colmeia.sent[0]!.body.transcript).toContain(SPOKEN);
  });

  it("keeps only a state per meeting, never the content", async () => {
    const columns = await database.pool.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'colmeia_deliveries' ORDER BY column_name",
    );
    expect(columns.rows.map((row) => row.column_name)).toEqual(["attempts", "meeting_id", "state", "updated_at"]);
  });

  it("skips a meeting with fewer than two known e-mails", async () => {
    const id = await meeting(lia, { invitees: ["convidada@fora.com"] });
    const colmeia = fakeColmeia();
    expect(await forwardMeetingTranscript(database.pool, id, { env: ENV, fetcher: colmeia.fetcher, attendees: noCalendar })).toBe("skipped");
    expect(colmeia.calls()).toBe(0);
    expect(await delivery(id)).toEqual({ state: "skipped", attempts: 1 });
  });

  it("counts the calendar attendees of the meeting", async () => {
    const id = await meeting(lia);
    const colmeia = fakeColmeia();
    const attendees: ColmeiaDeps["attendees"] = async () => [{ email: "Caio.Tavares@exemplo.com", name: "Caio" }];
    expect(await forwardMeetingTranscript(database.pool, id, { env: ENV, fetcher: colmeia.fetcher, attendees })).toBe("sent");
    expect([...(colmeia.sent[0]!.body.participants as string[])].sort()).toEqual([caio.email, lia.email]);
  });

  it("does not send the copy of a call another person recorded", async () => {
    const chosen = await meeting(caio, { invitees: [lia.email] });
    const copy = await meeting(lia, { invitees: [caio.email], captureOf: chosen });
    const colmeia = fakeColmeia();
    expect(await forwardMeetingTranscript(database.pool, copy, { env: ENV, fetcher: colmeia.fetcher, attendees: noCalendar })).toBe("not-forwarded");
    expect(colmeia.calls()).toBe(0);
  });

  it("retries a failure later and stops after a refusal", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    const down = fakeColmeia(503);
    expect(await forwardMeetingTranscript(database.pool, id, { env: ENV, fetcher: down.fetcher, attendees: noCalendar })).toBe("failed");
    expect(await delivery(id)).toEqual({ state: "failed", attempts: 1 });
    expect(await retryColmeiaDeliveries(database.pool, { env: ENV, fetcher: down.fetcher, attendees: noCalendar })).toBe(0);

    await database.pool.query("UPDATE colmeia_deliveries SET updated_at = now() - interval '1 hour' WHERE meeting_id = $1", [id]);
    const up = fakeColmeia();
    expect(await retryColmeiaDeliveries(database.pool, { env: ENV, fetcher: up.fetcher, attendees: noCalendar })).toBe(1);
    expect(up.calls()).toBe(1);
    expect(await delivery(id)).toEqual({ state: "sent", attempts: 2 });

    const refused = await meeting(lia, { invitees: [caio.email] });
    const strict = fakeColmeia(400);
    expect(await forwardMeetingTranscript(database.pool, refused, { env: ENV, fetcher: strict.fetcher, attendees: noCalendar })).toBe("rejected");
    await database.pool.query("UPDATE colmeia_deliveries SET updated_at = now() - interval '1 day' WHERE meeting_id = $1", [refused]);
    expect(await retryColmeiaDeliveries(database.pool, { env: ENV, fetcher: strict.fetcher, attendees: noCalendar })).toBe(0);
    expect(strict.calls()).toBe(1);
  });

  it("starts the send when the note of a finished meeting starts", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    await database.pool.query("UPDATE meetings SET state = 'summarizing' WHERE id = $1", [id]);
    const colmeia = fakeColmeia();
    vi.stubGlobal("fetch", colmeia.fetcher);
    await generateNotesForMeeting(database.pool, id, { model: null });
    await vi.waitFor(async () => expect(await delivery(id)).toEqual({ state: "sent", attempts: 1 }));
    expect(colmeia.sent[0]!.body.externalId).toBe(id);
  });

  it("leaves a sealed meeting to the recorder's app", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    await seal(id);
    const colmeia = fakeColmeia();
    expect(await forwardMeetingTranscript(database.pool, id, { env: ENV, fetcher: colmeia.fetcher, attendees: noCalendar })).toBe("sealed");
    expect(colmeia.calls()).toBe(0);
  });

  it("lists to the app only its sealed meetings with two e-mails that still wait", async () => {
    const wanted = await meeting(lia, { invitees: [caio.email] });
    await seal(wanted);
    const alone = await meeting(lia, { invitees: ["convidada@fora.com"] });
    await seal(alone);
    const plain = await meeting(lia, { invitees: [caio.email] });
    const old = await meeting(lia, { invitees: [caio.email] });
    await seal(old);
    await database.pool.query("UPDATE meetings SET ended_at = now() - interval '5 days' WHERE id = $1", [old]);

    const response = await call("pending", "GET");
    expect(response.status).toBe(200);
    const listed = ((await response.json()) as { meetings: string[] }).meetings;
    expect(listed).toContain(wanted);
    expect(listed).not.toContain(alone);
    expect(listed).not.toContain(plain);
    expect(listed).not.toContain(old);
    expect(await delivery(alone)).toEqual({ state: "skipped", attempts: 1 });

    process.env.AVEIA_COLMEIA = "off";
    expect(await pendingSealedForColmeia(database.pool, lia.id)).toEqual([]);
  });

  it("forwards the transcript the app sends for a sealed meeting, stores nothing of it and answers without the secret", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    await seal(id);
    const colmeia = fakeColmeia();
    vi.stubGlobal("fetch", colmeia.fetcher);
    const transcript = `Lia Moreira (00:01)\n${SPOKEN}`;

    const response = await call("send", "POST", { id }, { transcript });
    const text = await response.text();
    expect(response.status).toBe(200);
    expect(JSON.parse(text)).toEqual({ status: "sending" });
    expect(text).not.toContain(TOKEN);
    expect(text).not.toContain(ACCESS_SECRET);
    await vi.waitFor(async () => expect(await delivery(id)).toEqual({ state: "sent", attempts: 1 }));
    expect(colmeia.sent).toHaveLength(1);
    expect(colmeia.sent[0]!.body.transcript).toBe(transcript);
    expect(colmeia.sent[0]!.headers.authorization).toBe(`Bearer ${TOKEN}`);

    const stored = await database.pool.query<{ found: number }>(
      `SELECT (SELECT count(*) FROM transcript_lines WHERE meeting_id = $1)
            + (SELECT count(*) FROM meeting_transcript_blocks WHERE meeting_id = $1)
            + (SELECT count(*) FROM meetings WHERE id = $1 AND title LIKE '%' || $2 || '%') AS found`,
      [id, SPOKEN],
    );
    expect(Number(stored.rows[0]!.found)).toBe(0);
    const dump = await database.pool.query<{ row: string }>("SELECT row_to_json(d)::text AS row FROM colmeia_deliveries d WHERE meeting_id = $1", [id]);
    expect(dump.rows[0]!.row).not.toContain(SPOKEN);

    const again = await call("send", "POST", { id }, { transcript });
    expect(await again.json()).toEqual({ status: "sent" });
    expect(colmeia.calls()).toBe(1);
    expect((await call("pending", "GET").then((answer) => answer.json())) as { meetings: string[] }).toEqual({ meetings: expect.not.arrayContaining([id]) });
  });

  it("forwards the lines the app sends for a sealed meeting, with the e-mail only of a known company person", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    await seal(id);
    const colmeia = fakeColmeia();
    vi.stubGlobal("fetch", colmeia.fetcher);
    const transcript = `Lia Moreira (00:01)\n${SPOKEN}\n\nPessoa 1 (01:05)\nfechado`;
    const lines = [
      { speaker: "Lia Moreira", email: lia.email.toUpperCase(), startMs: 1_000, text: SPOKEN },
      { speaker: "Pessoa 1", email: "alguem@fora.com", startMs: 65_000, text: "fechado" },
      { speaker: "Pessoa 2", startMs: -5, text: "linha torta" },
      "lixo",
    ];
    expect(await (await call("send", "POST", { id }, { transcript, lines })).json()).toEqual({ status: "sending" });
    await vi.waitFor(async () => expect(await delivery(id)).toEqual({ state: "sent", attempts: 1 }));
    const body = colmeia.sent[0]!.body;
    expect(body.transcript).toBe(transcript);
    const started = await database.pool.query<{ started_at: Date }>("SELECT started_at FROM meetings WHERE id = $1", [id]);
    expect(body.lines).toEqual([
      { speaker: "Lia Moreira", email: lia.email, at: new Date(started.rows[0]!.started_at.getTime() + 1_000).toISOString(), text: SPOKEN },
      { speaker: "Pessoa 1", at: new Date(started.rows[0]!.started_at.getTime() + 65_000).toISOString(), text: "fechado" },
    ]);
  });

  it("lists a failed send to the app again and takes the new try", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    await seal(id);
    vi.stubGlobal("fetch", fakeColmeia(502).fetcher);
    const response = await call("send", "POST", { id }, { transcript: SPOKEN });
    const text = await response.text();
    expect(JSON.parse(text)).toEqual({ status: "sending" });
    expect(text).not.toContain(TOKEN);
    await vi.waitFor(async () => expect(await delivery(id)).toEqual({ state: "failed", attempts: 1 }));
    expect(((await (await call("pending", "GET")).json()) as { meetings: string[] }).meetings).toContain(id);

    const up = fakeColmeia();
    vi.stubGlobal("fetch", up.fetcher);
    expect(await (await call("send", "POST", { id }, { transcript: SPOKEN })).json()).toEqual({ status: "sending" });
    await vi.waitFor(async () => expect(await delivery(id)).toEqual({ state: "sent", attempts: 2 }));
    expect(up.calls()).toBe(1);
  });

  it("refuses a meeting the app does not own or that the server already sends", async () => {
    const caioMeeting = await meeting(caio, { invitees: [lia.email] });
    await seal(caioMeeting);
    vi.stubGlobal("fetch", fakeColmeia().fetcher);
    expect((await call("send", "POST", { id: caioMeeting }, { transcript: SPOKEN })).status).toBe(404);
    const plain = await meeting(lia, { invitees: [caio.email] });
    expect((await call("send", "POST", { id: plain }, { transcript: SPOKEN })).status).toBe(409);
  });

  it("answers off to the app while AVEIA_COLMEIA is off", async () => {
    const id = await meeting(lia, { invitees: [caio.email] });
    await seal(id);
    process.env.AVEIA_COLMEIA = "off";
    const colmeia = fakeColmeia();
    vi.stubGlobal("fetch", colmeia.fetcher);
    expect(await (await call("send", "POST", { id }, { transcript: SPOKEN })).json()).toEqual({ status: "off" });
    expect(colmeia.calls()).toBe(0);
    expect(await delivery(id)).toBeNull();
  });

  describe("resend of past meetings", () => {
    async function clearQueue(): Promise<void> {
      await database.pool.query("UPDATE colmeia_deliveries SET state = 'sent' WHERE state IN ('queued', 'sending', 'failed')");
    }

    it("queues again the meetings of the window, already sent or never tried, and leaves the rest", async () => {
      await clearQueue();
      const sent = await meeting(lia, { invitees: [caio.email] });
      expect(await forwardMeetingTranscript(database.pool, sent, { env: ENV, fetcher: fakeColmeia().fetcher, attendees: noCalendar })).toBe("sent");
      const neverTried = await meeting(lia, { invitees: [caio.email] });
      const sealed = await meeting(lia, { invitees: [caio.email] });
      await seal(sealed);
      const tooOld = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("UPDATE meetings SET ended_at = now() - interval '100 days' WHERE id = $1", [tooOld]);
      const deleted = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("UPDATE meetings SET deleted_at = now() WHERE id = $1", [deleted]);
      const inFlight = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state) VALUES ($1, 'sending')", [inFlight]);

      const plan = await planColmeiaResend(database.pool, 90);
      expect(plan.app).toBeGreaterThanOrEqual(1);
      expect(plan.alreadySent).toBeGreaterThanOrEqual(1);
      expect(await queueColmeiaResend(database.pool, 90)).toBe(plan.server + plan.app);
      expect(await delivery(sent)).toEqual({ state: "queued", attempts: 1 });
      expect(await delivery(neverTried)).toEqual({ state: "queued", attempts: 1 });
      expect(await delivery(sealed)).toEqual({ state: "queued", attempts: 1 });
      expect(await delivery(tooOld)).toBeNull();
      expect(await delivery(deleted)).toBeNull();
      expect(await delivery(inFlight)).toEqual({ state: "sending", attempts: 1 });
      expect(await queueColmeiaResend(database.pool, 90)).toBe(0);
      await clearQueue();
    });

    it("sends the queue in small batches from one pod at a time, keeping today's rules", async () => {
      await clearQueue();
      const ids: string[] = [];
      for (let index = 0; index < 3; index += 1) ids.push(await meeting(lia, { invitees: [caio.email] }));
      const alone = await meeting(lia, { invitees: ["convidada@fora.com"] });
      const empty = await meeting(lia, { invitees: [caio.email], lines: false });
      const sealed = await meeting(lia, { invitees: [caio.email] });
      await seal(sealed);
      await queueColmeiaResend(database.pool, 90);
      const colmeia = fakeColmeia();
      const deps = { env: { ...ENV, COLMEIA_RESEND_BATCH: "2" }, fetcher: colmeia.fetcher, attendees: noCalendar };

      const [first, blocked] = await Promise.all([sendQueuedColmeiaDeliveries(database.pool, deps), sendQueuedColmeiaDeliveries(database.pool, deps)]);
      expect([first, blocked].sort()).toEqual([0, 2]);
      expect(await retryColmeiaDeliveries(database.pool, deps)).toBe(0);
      while ((await sendQueuedColmeiaDeliveries(database.pool, deps)) > 0);

      for (const id of ids) expect((await delivery(id))?.state).toBe("sent");
      expect((await delivery(alone))?.state).toBe("skipped");
      expect((await delivery(empty))?.state).toBe("skipped");
      expect(await delivery(sealed)).toEqual({ state: "queued", attempts: 1 });
      expect(colmeia.sent.map((request) => request.body.externalId)).not.toContain(sealed);
      expect(new Set(colmeia.sent.map((request) => request.body.externalId)).size).toBe(colmeia.sent.length);
      expect(await sendQueuedColmeiaDeliveries(database.pool, { ...deps, env: { ...deps.env, AVEIA_COLMEIA: "off" } })).toBe(0);
      await clearQueue();
    });

    it("lists an old sealed meeting to its app only while it waits in the resend queue", async () => {
      await clearQueue();
      const old = await meeting(lia, { invitees: [caio.email] });
      await seal(old);
      await database.pool.query("UPDATE meetings SET ended_at = now() - interval '60 days' WHERE id = $1", [old]);
      expect(await pendingSealedForColmeia(database.pool, lia.id)).not.toContain(old);
      await queueColmeiaResend(database.pool, 90);
      expect(await pendingSealedForColmeia(database.pool, lia.id)).toContain(old);

      const colmeia = fakeColmeia();
      vi.stubGlobal("fetch", colmeia.fetcher);
      expect(await (await call("send", "POST", { id: old }, { transcript: SPOKEN })).json()).toEqual({ status: "sending" });
      await vi.waitFor(async () => expect(await delivery(old)).toEqual({ state: "sent", attempts: 2 }));
      expect(await pendingSealedForColmeia(database.pool, lia.id)).not.toContain(old);
      await clearQueue();
    });

    it("queues once per run named in COLMEIA_RESEND_RUN, from one pod, and logs only counts", async () => {
      await clearQueue();
      const id = await meeting(lia, { invitees: [caio.email] });
      expect(await startConfiguredResend(database.pool, {})).toBeNull();
      expect(await delivery(id)).toBeNull();
      const env = { COLMEIA_RESEND_RUN: "colmeia-90-dias:90" };
      const [first, second] = await Promise.all([startConfiguredResend(database.pool, env), startConfiguredResend(database.pool, env)]);
      expect([first, second].filter((count) => count !== null)).toHaveLength(1);
      expect(await delivery(id)).toEqual({ state: "queued", attempts: 1 });
      await clearQueue();
      (globalThis as { aveiaColmeiaResendChecked?: string }).aveiaColmeiaResendChecked = undefined;
      expect(await startConfiguredResend(database.pool, env)).toBeNull();
      expect((await delivery(id))?.state).toBe("sent");
      const run = await database.pool.query<{ days: number; queued: number }>("SELECT days, queued FROM colmeia_resend_runs WHERE id = 'colmeia-90-dias'");
      expect(run.rows[0]!.days).toBe(90);
      expect(run.rows[0]!.queued).toBeGreaterThanOrEqual(1);
      expect(logged.filter((line) => line.includes("colmeia resend colmeia-90-dias"))).toHaveLength(1);
    });

    it("queues again only what Colmeia did not take lately, ahead of the queue already waiting", async () => {
      await clearQueue();
      const waiting = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state, attempts, updated_at) VALUES ($1, 'queued', 1, now() - interval '10 minutes')", [waiting]);
      const rejected = await meeting(lia, { invitees: [caio.email] });
      const failed = await meeting(lia, { invitees: [caio.email] });
      const oldRejected = await meeting(lia, { invitees: [caio.email] });
      const sent = await meeting(lia, { invitees: [caio.email] });
      const never = await meeting(lia, { invitees: [caio.email] });
      const oldMeeting = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("UPDATE meetings SET ended_at = now() - interval '60 days' WHERE id = $1", [oldMeeting]);
      await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state, attempts, updated_at) VALUES ($1, 'rejected', 1, now())", [oldMeeting]);
      await database.pool.query(
        `INSERT INTO colmeia_deliveries (meeting_id, state, attempts, updated_at) VALUES
           ($1, 'rejected', 1, now()), ($2, 'failed', 8, now()), ($3, 'rejected', 1, now() - interval '3 days'), ($4, 'sent', 1, now())`,
        [rejected, failed, oldRejected, sent],
      );
      expect(await planColmeiaResend(database.pool, 1, true)).toEqual({ server: 3, app: 0, alreadySent: 0 });
      expect(await queueColmeiaResend(database.pool, 1, true)).toBe(3);
      expect(await delivery(oldMeeting)).toEqual({ state: "queued", attempts: 1 });
      expect(await delivery(rejected)).toEqual({ state: "queued", attempts: 1 });
      expect(await delivery(failed)).toEqual({ state: "queued", attempts: 1 });
      expect((await delivery(oldRejected))?.state).toBe("rejected");
      expect((await delivery(sent))?.state).toBe("sent");
      expect(await delivery(never)).toBeNull();
      const order = await database.pool.query<{ meeting_id: string }>("SELECT meeting_id FROM colmeia_deliveries WHERE state = 'queued' ORDER BY updated_at, meeting_id");
      expect(order.rows.map((row) => row.meeting_id).at(-1)).toBe(waiting);
      await clearQueue();
    });

    it("puts the listed meetings at the end of the queue, even the ones already sent", async () => {
      await clearQueue();
      const waiting = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state, attempts, updated_at) VALUES ($1, 'queued', 1, now() - interval '10 minutes')", [waiting]);
      const sent = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state, attempts) VALUES ($1, 'sent', 1)", [sent]);
      const early = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state, attempts, updated_at) VALUES ($1, 'queued', 1, now() - interval '20 minutes')", [early]);
      const inFlight = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("INSERT INTO colmeia_deliveries (meeting_id, state) VALUES ($1, 'sending')", [inFlight]);
      const trashed = await meeting(lia, { invitees: [caio.email] });
      await database.pool.query("UPDATE meetings SET deleted_at = now() WHERE id = $1", [trashed]);
      const other = await meeting(lia, { invitees: [caio.email] });

      const env = { COLMEIA_RESEND_RUN: `regra-nova:ids:${[sent, early, inFlight, trashed, "abcdefgh"].join(",")}` };
      expect(await startConfiguredResend(database.pool, env)).toBe(2);
      expect(await delivery(sent)).toEqual({ state: "queued", attempts: 1 });
      expect((await delivery(inFlight))?.state).toBe("sending");
      expect(await delivery(trashed)).toBeNull();
      expect(await delivery(other)).toBeNull();
      const order = await database.pool.query<{ meeting_id: string }>("SELECT meeting_id FROM colmeia_deliveries WHERE state = 'queued' ORDER BY updated_at, meeting_id");
      expect(order.rows.map((row) => row.meeting_id)[0]).toBe(waiting);
      expect(order.rows.map((row) => row.meeting_id).slice(-2).sort()).toEqual([early, sent].sort());
      expect(logged.filter((line) => line.includes("colmeia resend regra-nova"))).toEqual(["[aveia] colmeia resend regra-nova: queued 2 of 5 listed meetings at the end of the queue"]);
      await clearQueue();
      (globalThis as { aveiaColmeiaResendChecked?: string }).aveiaColmeiaResendChecked = undefined;
    });

    it("reads the batch size and the run only inside safe bounds", () => {
      expect(resendBatchSize({})).toBe(5);
      expect(resendBatchSize({ COLMEIA_RESEND_BATCH: "0" })).toBe(5);
      expect(resendBatchSize({ COLMEIA_RESEND_BATCH: "abc" })).toBe(5);
      expect(resendBatchSize({ COLMEIA_RESEND_BATCH: "500" })).toBe(20);
      expect(configuredResend({ COLMEIA_RESEND_RUN: "colmeia-90-dias:90" })).toEqual({ id: "colmeia-90-dias", days: 90, retryOnly: false });
      expect(configuredResend({ COLMEIA_RESEND_RUN: "colmeia-recusadas:1:retry" })).toEqual({ id: "colmeia-recusadas", days: 1, retryOnly: true });
      expect(configuredResend({ COLMEIA_RESEND_RUN: "colmeia:1:all" })).toBeNull();
      expect(configuredResend({ COLMEIA_RESEND_RUN: "regra:ids:abcdefgh,abcdefgh,ijklmnop" })).toEqual({ id: "regra", days: 120, retryOnly: false, meetingIds: ["abcdefgh", "ijklmnop"] });
      expect(configuredResend({ COLMEIA_RESEND_RUN: "regra:ids:../x" })).toBeNull();
      expect(configuredResend({ COLMEIA_RESEND_RUN: "regra:ids:" })).toBeNull();
      expect(configuredResend({ COLMEIA_RESEND_RUN: "colmeia:0" })).toBeNull();
      expect(configuredResend({ COLMEIA_RESEND_RUN: "colmeia:365" })).toBeNull();
      expect(configuredResend({ COLMEIA_RESEND_RUN: "Colmeia:90" })).toBeNull();
      expect(configuredResend({ COLMEIA_RESEND_RUN: "90" })).toBeNull();
      expect(configuredResend({})).toBeNull();
    });
  });
});
