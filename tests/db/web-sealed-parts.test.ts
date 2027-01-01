import { randomBytes } from "node:crypto";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { newMeetingId } from "@/lib/ids";
import { savePreferences } from "@/lib/preferences";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type Listed = { parts: { kind: string; source: string; seq: number; keyVersion: number; sealed: string }[]; next: string | null };

const BASE = "http://aveia.test";

const MODULES = {
  publicKey: () => import("@/app/api/e2e/me/public-key/route"),
  token: () => import("@/app/api/transcription/token/route"),
  part: () => import("@/app/api/meetings/[id]/sealed/[kind]/[seq]/route"),
  parts: () => import("@/app/api/app/e2e/meetings/[id]/web-parts/route"),
  pending: () => import("@/app/api/app/e2e/web-parts/pending/route"),
  stop: () => import("@/app/api/meetings/[id]/stop/route"),
  meeting: () => import("@/app/api/meetings/[id]/route"),
  start: () => import("@/app/api/meetings/route"),
} as const;

const APP_ROUTES = new Set<keyof typeof MODULES>(["parts", "pending"]);

type Caller = { email: string; token: string };

async function call(
  name: keyof typeof MODULES,
  method: string,
  caller: Caller,
  options: { params?: Record<string, string>; query?: string; body?: BodyInit; contentType?: string } = {},
): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler;
  const headers: Record<string, string> = APP_ROUTES.has(name) ? { authorization: `Bearer ${caller.token}` } : { "x-auth-request-email": caller.email };
  if (options.contentType) headers["content-type"] = options.contentType;
  const init: RequestInit = { method, headers };
  if (options.body !== undefined) init.body = options.body;
  return handler(new Request(`${BASE}/api/x${options.query ?? ""}`, init), { params: Promise.resolve(options.params ?? {}) });
}

function sealedPart(size = 200): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(new ArrayBuffer(size));
  bytes.set(randomBytes(80), 0);
  bytes.set(new TextEncoder().encode("e2e:v1:"), 80);
  bytes.set(randomBytes(size - 87), 87);
  return bytes;
}

async function errorOf(response: Response): Promise<{ status: number; error: string }> {
  return { status: response.status, error: ((await response.json()) as { error: string }).error };
}

describe.skipIf(!hasTestDatabase)("the browser records sealed to the owner's key and only the owner's app reads it back", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const tokens = { lia: { email: "", token: "" }, caio: { email: "", token: "" } };
  const previousEnv = { ...process.env };

  async function addKey(person: Person, version = 1): Promise<void> {
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, $2, $3, $4)", [person.id, version, randomBytes(64), randomBytes(64)]);
  }

  async function meeting(owner: Person, state = "recording", endedAt: Date | null = null): Promise<string> {
    const id = newMeetingId();
    await database.pool.query("INSERT INTO meetings (id, owner_id, state, source, ended_at) VALUES ($1, $2, $3, 'audio', $4)", [id, owner.id, state, endedAt]);
    return id;
  }

  const settled = (id: string) =>
    vi.waitFor(
      async () => {
        const state = await database.pool.query<{ state: string }>("SELECT state FROM meetings WHERE id = $1", [id]);
        expect(state.rows[0]?.state).toBe("ready");
      },
      { timeout: 5000, interval: 50 },
    );

  const put = (token: Caller, id: string, kind: string, seq: number, query: string, body: Uint8Array<ArrayBuffer> = sealedPart()) =>
    call("part", "PUT", token, { params: { id, kind, seq: String(seq) }, query, body, contentType: "application/octet-stream" });

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.ELEVENLABS_KEYTERMS;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    tokens.lia = { email: lia.email, token: (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token };
    tokens.caio = { email: caio.email, token: (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token };
    await addKey(lia);
    await addKey(lia, 2);
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
    delete process.env.AVEIA_E2E_EMAILS;
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("does not exist for accounts outside the end-to-end list", async () => {
    process.env.AVEIA_E2E = "off";
    const id = await meeting(lia);
    expect((await call("publicKey", "GET", tokens.lia)).status).toBe(404);
    expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(404);
    expect((await call("parts", "GET", tokens.lia, { params: { id } })).status).toBe(404);
    process.env.AVEIA_E2E_EMAILS = "lia.moreira@exemplo.com";
    expect((await call("publicKey", "GET", tokens.lia)).status).toBe(200);
    expect((await call("publicKey", "GET", tokens.caio)).status).toBe(404);
  });

  it("hands the browser the owner's latest public key, and says when there is none yet", async () => {
    const response = await call("publicKey", "GET", tokens.lia);
    const key = (await response.json()) as { email: string; version: number; publicIdentity: string; accountSignature: string; recoverySlots?: unknown };
    expect(key.email).toBe(lia.email);
    expect(key.version).toBe(2);
    expect(Buffer.from(key.publicIdentity, "base64url")).toHaveLength(64);
    expect(key.recoverySlots).toBeUndefined();
    expect(await errorOf(await call("publicKey", "GET", tokens.caio))).toEqual({ status: 404, error: "no-key" });
  });

  it("stores only sealed parts, from the owner, against the owner's current key", async () => {
    const id = await meeting(lia);
    expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    expect((await put(tokens.lia, id, "transcript", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    expect(await errorOf(await put(tokens.lia, id, "audio", 1, "?source=mic&keyVersion=1"))).toEqual({ status: 409, error: "stale-key" });
    const plain = new Uint8Array(new ArrayBuffer(300));
    plain.fill(65);
    expect(await errorOf(await put(tokens.lia, id, "audio", 1, "?source=mic&keyVersion=2", plain))).toEqual({ status: 400, error: "not-sealed" });
    expect(await errorOf(await put(tokens.lia, id, "audio", 1, "?source=speaker&keyVersion=2"))).toEqual({ status: 400, error: "invalid-source" });
    expect(await errorOf(await put(tokens.lia, id, "video", 1, "?source=mic&keyVersion=2"))).toEqual({ status: 400, error: "invalid-kind" });
    expect(await errorOf(await put(tokens.lia, id, "audio", 100_001, "?source=mic&keyVersion=2"))).toEqual({ status: 400, error: "invalid-seq" });
    expect((await put(tokens.caio, id, "audio", 1, "?source=mic&keyVersion=2")).status).toBe(403);
    expect((await call("part", "PUT", { email: "", token: tokens.lia.token }, { params: { id, kind: "audio", seq: "1" }, query: "?source=mic&keyVersion=2", body: sealedPart() })).status).toBe(401);
    expect((await call("parts", "GET", { email: lia.email, token: "" }, { params: { id } })).status).toBe(401);
    const stored = await database.pool.query("SELECT kind, source, seq, key_version FROM web_sealed_parts WHERE meeting_id = $1 ORDER BY kind, seq", [id]);
    expect(stored.rows).toEqual([
      { kind: "audio", source: "mic", seq: 0, key_version: 2 },
      { kind: "transcript", source: "mic", seq: 0, key_version: 2 },
    ]);
  });

  it("marks a meeting the browser recorded sealed as sealed in the list, so it opens only in the app", async () => {
    const { listMeetingsForViewer } = await import("@/lib/meetings");
    const open = await meeting(lia);
    const recorded = await meeting(lia);
    expect((await put(tokens.lia, recorded, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    const items = await listMeetingsForViewer(database.pool, lia, { kind: "mine" });
    expect(items.find((item) => item.id === open)?.sealed).toBe(false);
    expect(items.find((item) => item.id === recorded)?.sealed).toBe(true);
    expect(Object.keys(items.find((item) => item.id === recorded) ?? {})).not.toContain("webParts");
  });

  it("refuses parts bigger than 2 MiB", async () => {
    const id = await meeting(lia);
    expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2", sealedPart(2 * 1024 * 1024 + 1))).status).toBe(413);
    expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2", sealedPart(2 * 1024 * 1024))).status).toBe(200);
  });

  it("keeps the recording alive while sealed audio arrives", async () => {
    const id = await meeting(lia);
    await database.pool.query("UPDATE meetings SET last_beat_at = now() - interval '10 minutes' WHERE id = $1", [id]);
    await put(tokens.lia, id, "audio", 0, "?source=tab&keyVersion=2");
    const beat = await database.pool.query<{ fresh: boolean }>("SELECT last_beat_at > now() - interval '1 minute' AS fresh FROM meetings WHERE id = $1", [id]);
    expect(beat.rows[0]?.fresh).toBe(true);
  });

  it("takes late parts for 30 days after the end, and none once the app built the meeting", async () => {
    const recent = await meeting(lia, "ready", new Date(Date.now() - 60 * 60 * 1000));
    expect((await put(tokens.lia, recent, "transcript", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    const weekend = await meeting(lia, "ready", new Date(Date.now() - 3 * 24 * 60 * 60 * 1000));
    expect((await put(tokens.lia, weekend, "transcript", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    const old = await meeting(lia, "ready", new Date(Date.now() - 31 * 24 * 60 * 60 * 1000));
    expect(await errorOf(await put(tokens.lia, old, "transcript", 0, "?source=mic&keyVersion=2"))).toEqual({ status: 400, error: "too-late" });
    await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [recent]);
    expect((await put(tokens.lia, recent, "transcript", 1, "?source=mic&keyVersion=2")).status).toBe(200);
    await database.pool.query("INSERT INTO meeting_transcript_blocks (meeting_id, minute, sealed) VALUES ($1, 0, $2)", [recent, `e2e:v1:${"A".repeat(60)}`]);
    expect(await errorOf(await put(tokens.lia, recent, "transcript", 2, "?source=mic&keyVersion=2"))).toEqual({ status: 409, error: "built" });
  });

  it("starts a browser recording already sealed, with the owner's three meeting keys", async () => {
    const wraps = ["owner", "summary", "transcript"].map((kind) => ({ email: lia.email, kind, keyVersion: 2, wrap: randomBytes(80).toString("base64url") }));
    const started = await call("start", "POST", tokens.lia, { body: JSON.stringify({ sources: ["mic"], title: "Plano aberto", e2e: { fields: {}, wraps } }), contentType: "application/json" });
    expect(started.status).toBe(201);
    const { id } = (await started.json()) as { id: string };
    const row = await database.pool.query<{ kinds: string[] }>(
      "SELECT array_agg(w.kind ORDER BY w.kind) AS kinds FROM meeting_e2e e JOIN meeting_key_wraps w ON w.meeting_id = e.meeting_id WHERE e.meeting_id = $1",
      [id],
    );
    expect(row.rows[0]).toEqual({ kinds: ["owner", "summary", "transcript"] });
    const stopped = await call("stop", "POST", tokens.lia, { params: { id }, body: "{}", contentType: "application/json" });
    expect(stopped.status).toBe(200);
    await settled(id);
  });

  it("dates a shared audio by its own length, however long the upload takes", async () => {
    const wraps = ["owner", "summary", "transcript"].map((kind) => ({ email: lia.email, kind, keyVersion: 2, wrap: randomBytes(80).toString("base64url") }));
    const endedAt = Date.now() - 60 * 60 * 1000;
    const startedAt = endedAt - 185_000;
    const started = await call("start", "POST", tokens.lia, { body: JSON.stringify({ sources: ["mic"], startedAt, e2e: { fields: {}, wraps } }), contentType: "application/json" });
    const { id } = (await started.json()) as { id: string };
    expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    expect((await call("stop", "POST", tokens.lia, { params: { id }, body: JSON.stringify({ endedAt }), contentType: "application/json" })).status).toBe(200);
    const row = await database.pool.query<{ started_at: Date; seconds: number }>("SELECT started_at, seconds FROM meetings WHERE id = $1", [id]);
    expect(row.rows[0]?.started_at.getTime()).toBe(startedAt);
    expect(row.rows[0]?.seconds).toBe(185);
    await settled(id);
  });

  it.each([{ startedAt: Date.now() + 60 * 60 * 1000 }, { startedAt: 1_000 }, { startedAt: "yesterday" }])("starts now when the start is not believable: %o", async (given) => {
    const wraps = ["owner", "summary", "transcript"].map((kind) => ({ email: lia.email, kind, keyVersion: 2, wrap: randomBytes(80).toString("base64url") }));
    const before = Date.now();
    const started = await call("start", "POST", tokens.lia, { body: JSON.stringify({ sources: ["mic"], ...given, e2e: { fields: {}, wraps } }), contentType: "application/json" });
    const { id } = (await started.json()) as { id: string };
    const row = await database.pool.query<{ started_at: Date }>("SELECT started_at FROM meetings WHERE id = $1", [id]);
    expect(row.rows[0]?.started_at.getTime()).toBeGreaterThanOrEqual(before);
    expect(row.rows[0]?.started_at.getTime()).toBeLessThanOrEqual(Date.now());
    expect((await call("stop", "POST", tokens.lia, { params: { id }, body: JSON.stringify({ endedAt: 1_000 }), contentType: "application/json" })).status).toBe(200);
    const ended = await database.pool.query<{ ended_at: Date }>("SELECT ended_at FROM meetings WHERE id = $1", [id]);
    expect(ended.rows[0]?.ended_at.getTime()).toBeGreaterThanOrEqual(before);
    await settled(id);
  });

  it("refuses a sealed start for accounts outside end-to-end and a start without the owner's key", async () => {
    const wraps = [{ email: lia.email, kind: "summary", keyVersion: 2, wrap: randomBytes(80).toString("base64url") }];
    const noOwner = await call("start", "POST", tokens.lia, { body: JSON.stringify({ sources: ["mic"], e2e: { wraps } }), contentType: "application/json" });
    expect(await errorOf(noOwner)).toEqual({ status: 400, error: "owner-wrap-required" });
    process.env.AVEIA_E2E = "off";
    const off = await call("start", "POST", tokens.lia, { body: JSON.stringify({ sources: ["mic"], e2e: { wraps } }), contentType: "application/json" });
    expect(off.status).toBe(404);
  });

  it("tells the owner's app which finished meetings have quiet browser parts to build", async () => {
    const quiet = await meeting(lia, "ready", new Date(Date.now() - 60 * 60 * 1000));
    const fresh = await meeting(lia, "ready", new Date(Date.now() - 60 * 1000));
    const live = await meeting(lia);
    const empty = await meeting(lia, "ready", new Date(Date.now() - 60 * 60 * 1000));
    for (const id of [quiet, fresh, live]) expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    await database.pool.query("UPDATE web_sealed_parts SET created_at = now() - interval '10 minutes' WHERE meeting_id = ANY($1::text[])", [[quiet, live]]);
    const listed = async (caller: Caller) => ((await (await call("pending", "GET", caller)).json()) as { meetingIds: string[] }).meetingIds;
    const lias = await listed(tokens.lia);
    const answer = (await (await call("pending", "GET", tokens.lia)).json()) as { items: { meetingId: string; state: string; startedAt: string; endedAt: string | null }[] };
    const item = answer.items.find((entry) => entry.meetingId === quiet);
    expect(item?.state).toBe("ready");
    expect(Number.isNaN(Date.parse(item?.startedAt ?? ""))).toBe(false);
    expect(item?.endedAt).not.toBeNull();
    expect(lias).toContain(quiet);
    expect(lias).not.toContain(fresh);
    expect(lias).not.toContain(live);
    expect(lias).not.toContain(empty);
    expect(await listed(tokens.caio)).toEqual([]);
    await database.pool.query("UPDATE meetings SET deleted_at = now() WHERE id = $1", [quiet]);
    expect(await listed(tokens.lia)).not.toContain(quiet);
    expect((await call("pending", "GET", { email: lia.email, token: "" })).status).toBe(401);
    process.env.AVEIA_E2E = "off";
    expect((await call("pending", "GET", tokens.lia)).status).toBe(404);
  });

  it("keeps parts until the app takes them, and deletes them only 30 days after the end", async () => {
    const { deleteUnclaimedWebParts } = await import("@/lib/web-sealed-parts");
    const fresh = await meeting(lia, "ready", new Date(Date.now() - 60 * 60 * 1000));
    const weekend = await meeting(lia, "ready", new Date(Date.now() - 60 * 60 * 1000));
    const stale = await meeting(lia, "ready", new Date(Date.now() - 60 * 60 * 1000));
    expect((await put(tokens.lia, fresh, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    expect((await put(tokens.lia, weekend, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    expect((await put(tokens.lia, stale, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    await database.pool.query("UPDATE meetings SET ended_at = now() - interval '4 days' WHERE id = $1", [weekend]);
    await database.pool.query("UPDATE meetings SET ended_at = now() - interval '31 days' WHERE id = $1", [stale]);
    await deleteUnclaimedWebParts(database.pool);
    const left = await database.pool.query<{ meeting_id: string }>("SELECT meeting_id FROM web_sealed_parts WHERE meeting_id = ANY($1::text[]) ORDER BY meeting_id", [[fresh, weekend, stale]]);
    expect(left.rows.map((row) => row.meeting_id)).toEqual([fresh, weekend].sort());
  });

  it("never summarizes on the server a meeting the browser recorded sealed", async () => {
    const id = await meeting(lia);
    expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    const stopped = await call("stop", "POST", tokens.lia, { params: { id }, body: "{}", contentType: "application/json" });
    expect(stopped.status).toBe(200);
    await vi.waitFor(
      async () => {
        const row = await database.pool.query<{ state: string; summary_error: string | null }>("SELECT state, summary_error FROM meetings WHERE id = $1", [id]);
        expect(row.rows[0]).toEqual({ state: "ready", summary_error: null });
      },
      { timeout: 5000, interval: 50 },
    );
    const lines = await database.pool.query("SELECT 1 FROM transcript_lines WHERE meeting_id = $1", [id]);
    expect(lines.rowCount).toBe(0);
  });

  it("refuses open text on a meeting the browser recorded sealed, before the app builds it", async () => {
    const id = await meeting(lia);
    expect((await put(tokens.lia, id, "audio", 0, "?source=mic&keyVersion=2")).status).toBe(200);
    const renamed = await call("meeting", "PATCH", tokens.lia, { params: { id }, body: JSON.stringify({ title: "Plano aberto" }), contentType: "application/json" });
    expect(await errorOf(renamed)).toEqual({ status: 409, error: "sealed" });
    const added = await call("meeting", "PATCH", tokens.lia, { params: { id }, body: JSON.stringify({ addSource: "tab" }), contentType: "application/json" });
    expect(added.status).toBe(200);
  });

  it("gives the owner's app the parts page by page, in order, and deletes them on request", async () => {
    const id = await meeting(lia);
    for (const seq of [2, 0, 1]) await put(tokens.lia, id, "audio", seq, "?source=mic&keyVersion=2", sealedPart(1024 * 1024 + seq));
    await put(tokens.lia, id, "audio", 0, "?source=tab&keyVersion=2");
    await put(tokens.lia, id, "transcript", 0, "?source=mic&keyVersion=2");
    const seen: string[] = [];
    let after = "";
    for (let page = 0; page < 10; page += 1) {
      const response = await call("parts", "GET", tokens.lia, { params: { id }, query: after ? `?after=${after}` : "" });
      expect(response.status).toBe(200);
      const body = (await response.json()) as Listed;
      seen.push(...body.parts.map((part) => `${part.kind}:${part.source}:${part.seq}`));
      for (const part of body.parts) expect(Buffer.from(part.sealed, "base64url").subarray(80, 87).toString("utf8")).toBe("e2e:v1:");
      if (!body.next) break;
      after = body.next;
    }
    expect(seen).toEqual(["audio:mic:0", "audio:mic:1", "audio:mic:2", "audio:tab:0", "transcript:mic:0"]);
    expect((await call("parts", "GET", tokens.caio, { params: { id } })).status).toBe(403);
    expect((await call("parts", "DELETE", tokens.caio, { params: { id } })).status).toBe(403);
    const deleted = await call("parts", "DELETE", tokens.lia, { params: { id } });
    expect(await deleted.json()).toEqual({ deleted: 5 });
    expect(((await (await call("parts", "GET", tokens.lia, { params: { id } })).json()) as Listed).parts).toEqual([]);
  });

  it("hands the browser a single-use transcription token with zero retention", async () => {
    process.env.ELEVENLABS_API_KEY = "fake-key";
    await savePreferences(database.pool, lia.id, { transcriber: "elevenlabs" });
    const asked: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push(url);
      return new Response(JSON.stringify({ token: "sutkn_teste" }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const response = await call("token", "POST", tokens.lia, { body: JSON.stringify({ mode: "batch", retention: "zero" }), contentType: "application/json" });
    const body = (await response.json()) as { token: string; url: string; retention: string };
    expect(response.status).toBe(200);
    expect(body.token).toBe("sutkn_teste");
    expect(body.retention).toBe("zero");
    expect(body.url).toContain("enable_logging=false");
    expect(asked).toEqual(["https://api.elevenlabs.io/v1/single-use-token/batch_scribe"]);
  });
});
