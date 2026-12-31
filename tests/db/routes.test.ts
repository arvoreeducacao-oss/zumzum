import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { hashDeviceToken } from "@/lib/identity";
import { createMeeting, endMeeting, setMeetingSharing, upsertCaptionLines } from "@/lib/meetings";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { createDeviceToken, revokeDevice } from "@/lib/users";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("rotas: header do proxy de um lado, bearer do outro", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  let liaToken: string;
  let liaDeviceId: string;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com,parceira.com.br";
    process.env.AVEIA_ADMIN_EMAILS = "lia.moreira@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AI_GATEWAY_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    const created = await createDeviceToken(database.pool, lia.id, "Chrome de teste");
    liaToken = created.token;
    liaDeviceId = created.device.id;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("/api/ext/me ignora X-Auth-Request-Email: header forjado sozinho dá 401", async () => {
    const { GET } = await import("@/app/api/ext/me/route");
    const forged = await GET(new Request("http://aveia.test/api/ext/me", { headers: { "x-auth-request-email": lia.email } }));
    expect(forged.status).toBe(401);
    const empty = await GET(new Request("http://aveia.test/api/ext/me"));
    expect(empty.status).toBe(401);
  });

  it("/api/ext/me responde quem é o dono do token, mesmo com header de outra pessoa", async () => {
    const { GET } = await import("@/app/api/ext/me/route");
    const response = await GET(
      new Request("http://aveia.test/api/ext/me", {
        headers: { authorization: `Bearer ${liaToken}`, "x-auth-request-email": caio.email },
      }),
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ email: lia.email, name: lia.name });
  });

  it("o token fica no banco só como hash SHA-256", async () => {
    const rows = await database.pool.query("SELECT token_hash FROM device_tokens WHERE id = $1", [liaDeviceId]);
    expect(rows.rows[0].token_hash).toBe(hashDeviceToken(liaToken));
    const leaked = await database.pool.query("SELECT count(*)::int AS total FROM device_tokens WHERE token_hash = $1", [liaToken]);
    expect(leaked.rows[0].total).toBe(0);
  });

  it("rota normal não aceita bearer como identidade", async () => {
    const { GET } = await import("@/app/api/devices/route");
    const context = { params: Promise.resolve({}) };
    const withBearer = await GET(new Request("http://aveia.test/api/devices", { headers: { authorization: `Bearer ${liaToken}` } }), context);
    expect(withBearer.status).toBe(401);
    const withHeader = await GET(new Request("http://aveia.test/api/devices", { headers: { "x-auth-request-email": lia.email } }), context);
    expect(withHeader.status).toBe(200);
    const body = (await withHeader.json()) as { devices: Record<string, unknown>[] };
    expect(body.devices).toHaveLength(1);
    expect(JSON.stringify(body)).not.toContain(liaToken);
    expect(JSON.stringify(body)).not.toContain(hashDeviceToken(liaToken));
    const outsider = await GET(new Request("http://aveia.test/api/devices", { headers: { "x-auth-request-email": "alguem@gmail.com" } }), context);
    expect(outsider.status).toBe(401);
  });

  it("CORS das rotas da extensão só vale para origem de extensão", async () => {
    const { GET, OPTIONS } = await import("@/app/api/ext/me/route");
    const preflight = OPTIONS(new Request("http://aveia.test/api/ext/me", { method: "OPTIONS", headers: { origin: "chrome-extension://abcdefghijklmnop" } }));
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get("access-control-allow-origin")).toBe("chrome-extension://abcdefghijklmnop");
    expect(preflight.headers.get("access-control-allow-headers")).toContain("authorization");
    const firefox = await GET(new Request("http://aveia.test/api/ext/me", { headers: { origin: "moz-extension://1b2c3d4e-aaaa-bbbb-cccc-1234567890ab", authorization: `Bearer ${liaToken}` } }));
    expect(firefox.headers.get("access-control-allow-origin")).toBe("moz-extension://1b2c3d4e-aaaa-bbbb-cccc-1234567890ab");
    const website = await GET(new Request("http://aveia.test/api/ext/me", { headers: { origin: "https://site-qualquer.com", authorization: `Bearer ${liaToken}` } }));
    expect(website.headers.get("access-control-allow-origin")).toBeNull();
    const unauthorized = await GET(new Request("http://aveia.test/api/ext/me", { headers: { origin: "chrome-extension://abcdefghijklmnop" } }));
    expect(unauthorized.status).toBe(401);
    expect(unauthorized.headers.get("access-control-allow-origin")).toBe("chrome-extension://abcdefghijklmnop");
  });

  it("POST /api/ext/captions segue o contrato e recusa corpo grande demais", async () => {
    const { POST } = await import("@/app/api/ext/captions/route");
    const send = (body: unknown, headers: Record<string, string> = { authorization: `Bearer ${liaToken}` }) =>
      POST(new Request("http://aveia.test/api/ext/captions", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(body) }));
    const base = { captions: true, inCall: true, sentAt: Date.now(), title: "Contrato", tab: 3, id: 1 };

    const forged = await send({ ...base, command: "start", lines: [] }, { "x-auth-request-email": lia.email });
    expect(forged.status).toBe(401);

    const started = await send({ ...base, command: "start", lines: [{ key: "k1", speaker: "Caio Tavares", text: "Oi pessoal", seenAt: Date.now() }] });
    expect(started.status).toBe(200);
    const payload = (await started.json()) as Record<string, unknown>;
    expect(Object.keys(payload).sort()).toEqual(["meetingId", "meetingStartedAt", "now", "recording", "startedAt", "url"]);
    expect(payload.recording).toBe(true);
    expect(typeof payload.startedAt).toBe("number");
    expect(typeof payload.now).toBe("number");
    expect(payload.url).toBe(`http://aveia.test/n/${payload.meetingId}`);

    const owner = await database.pool.query("SELECT owner_id, visibility FROM meetings WHERE id = $1", [payload.meetingId]);
    expect(owner.rows[0]).toEqual({ owner_id: lia.id, visibility: "private" });

    const oversizedLine = await send({ ...base, command: "", lines: [{ key: "k2", speaker: "x", text: "palavra ".repeat(150_000), seenAt: Date.now() }] });
    expect(oversizedLine.status).toBe(200);
    const stored = await queryMeeting(database.pool, "SELECT text FROM transcript_lines WHERE meeting_id = $1 AND key = 'k2'", [payload.meetingId]);
    expect(stored.rows[0]!.text.length).toBeLessThanOrEqual(6000);

    const withoutTab = await send({ captions: true, inCall: true, command: "", lines: [{ key: "k3", text: "sem aba", seenAt: Date.now() }] });
    expect(withoutTab.status).toBe(200);
    expect(((await withoutTab.json()) as { recording: boolean }).recording).toBe(false);

    const stop = await send({ ...base, id: 9, command: "stop", lines: [] });
    expect(stop.status).toBe(200);
    expect(await stop.json()).toMatchObject({ recording: false, meetingId: payload.meetingId });

    const invalid = await POST(new Request("http://aveia.test/api/ext/captions", { method: "POST", headers: { authorization: `Bearer ${liaToken}` }, body: "{quebrado" }));
    expect(invalid.status).toBe(400);
  });

  it("token revogado para de valer", async () => {
    const extra = await createDeviceToken(database.pool, caio.id, "Firefox de teste");
    const { GET } = await import("@/app/api/ext/me/route");
    const before = await GET(new Request("http://aveia.test/api/ext/me", { headers: { authorization: `Bearer ${extra.token}` } }));
    expect(before.status).toBe(200);
    expect(await revokeDevice(database.pool, lia.id, extra.device.id)).toBe(false);
    expect(await revokeDevice(database.pool, caio.id, extra.device.id)).toBe(true);
    const after = await GET(new Request("http://aveia.test/api/ext/me", { headers: { authorization: `Bearer ${extra.token}` } }));
    expect(after.status).toBe(401);
  });

  it("só as notas: a rota da transcrição devolve vazio para o colega e cheio para o dono", async () => {
    const folderId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, folderId, lia, caio.email);
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Só notas", source: "captions" });
    await upsertCaptionLines(database.pool, meetingId, [{ key: "a", speaker: "Marina de Fora", text: "fala reservada", seenAt: Date.now() }]);
    await endMeeting(database.pool, meetingId, "stopped");
    await setMeetingSharing(database.pool, meetingId, { visibility: "folder", folderId, shareTranscript: false });
    const { GET } = await import("@/app/api/meetings/[id]/live/route");
    const read = async (email: string) => {
      const response = await GET(new Request(`http://aveia.test/api/meetings/${meetingId}/live`, { headers: { "x-auth-request-email": email } }), {
        params: Promise.resolve({ id: meetingId }),
      });
      return { status: response.status, text: await response.text() };
    };
    const asOwner = await read(lia.email);
    expect(asOwner.text).toContain("fala reservada");
    const asColleague = await read(caio.email);
    expect(asColleague.status).toBe(200);
    expect(asColleague.text).not.toContain("fala reservada");
    expect(JSON.parse(asColleague.text).lines).toEqual([]);
    const asStranger = await read("dani.prado@parceira.com.br");
    expect(asStranger.status).toBe(404);
  });

  it("colega não muda o compartilhamento nem o título de reunião alheia, e POST vindo de outro site é barrado", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Da Lia", source: "captions" });
    await endMeeting(database.pool, meetingId, "stopped");
    await setMeetingSharing(database.pool, meetingId, { visibility: "link", folderId: null, shareTranscript: true });
    const share = await import("@/app/api/meetings/[id]/share/route");
    const context = { params: Promise.resolve({ id: meetingId }) };
    const request = (email: string, extra: Record<string, string> = {}) =>
      new Request(`http://aveia.test/api/meetings/${meetingId}/share`, {
        method: "PUT",
        headers: { "x-auth-request-email": email, "content-type": "application/json", ...extra },
        body: JSON.stringify({ visibility: "private" }),
      });
    expect((await share.PUT(request(caio.email), context)).status).toBe(403);
    expect((await share.PUT(request(lia.email, { origin: "https://site-qualquer.com", host: "aveia.test" }), context)).status).toBe(403);
    expect((await share.PUT(request(lia.email, { "sec-fetch-site": "cross-site" }), context)).status).toBe(403);
    const still = await database.pool.query("SELECT visibility FROM meetings WHERE id = $1", [meetingId]);
    expect(still.rows[0].visibility).toBe("link");
    expect((await share.PUT(request(lia.email, { origin: "http://aveia.test", host: "aveia.test", "sec-fetch-site": "same-origin" }), context)).status).toBe(200);
    const changed = await database.pool.query("SELECT visibility FROM meetings WHERE id = $1", [meetingId]);
    expect(changed.rows[0].visibility).toBe("private");
  });

  it("shares the transcript when the owner saves the sharing without shareTranscript, as the site does", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Só as notas antes", source: "captions" });
    await endMeeting(database.pool, meetingId, "stopped");
    await setMeetingSharing(database.pool, meetingId, { visibility: "link", folderId: null, shareTranscript: false });
    const share = await import("@/app/api/meetings/[id]/share/route");
    const response = await share.PUT(
      new Request(`http://aveia.test/api/meetings/${meetingId}/share`, {
        method: "PUT",
        headers: { "x-auth-request-email": lia.email, "content-type": "application/json", origin: "http://aveia.test", host: "aveia.test", "sec-fetch-site": "same-origin" },
        body: JSON.stringify({ visibility: "link", folderId: null }),
      }),
      { params: Promise.resolve({ id: meetingId }) },
    );
    expect(response.status).toBe(200);
    const saved = await database.pool.query("SELECT share_transcript FROM meetings WHERE id = $1", [meetingId]);
    expect(saved.rows[0].share_transcript).toBe(true);
  });

  it("records outside Meet without a consent box and keeps the audio chunk pending without a key", async () => {
    const meetings = await import("@/app/api/meetings/route");
    const create = (body: unknown) =>
      meetings.POST(
        new Request("http://aveia.test/api/meetings", { method: "POST", headers: { "x-auth-request-email": lia.email, "content-type": "application/json" }, body: JSON.stringify(body) }),
        { params: Promise.resolve({}) },
      );
    const withoutSources = await create({});
    expect(withoutSources.status).toBe(201);
    const { id: silentId } = (await withoutSources.json()) as { id: string };
    expect((await database.pool.query("SELECT audio_sources FROM meetings WHERE id = $1", [silentId])).rows[0].audio_sources).toEqual([]);
    const created = await create({ sources: ["mic", "tab"], title: "Conversa de corredor" });
    expect(created.status).toBe(201);
    const { id } = (await created.json()) as { id: string };
    const chunk = await import("@/app/api/meetings/[id]/chunk/route");
    process.env.DATA_DIR = `/tmp/aveia-test-data-${database.name}`;
    const at = Date.now();
    const upload = (email: string, source: string, mime = "audio/webm;codecs=opus") =>
      chunk.POST(
        new Request(`http://aveia.test/api/meetings/${id}/chunk?source=${source}&at=${at}`, { method: "POST", headers: { "x-auth-request-email": email, "content-type": mime }, body: new Uint8Array([1, 2, 3]) }),
        { params: Promise.resolve({ id }) },
      );
    const first = await upload(lia.email, "mic");
    expect(await first.json()).toEqual({ status: "pending", duplicate: false });
    const second = await upload(lia.email, "mic");
    expect(await second.json()).toEqual({ status: "pending", duplicate: true });
    expect((await upload(lia.email, "camera")).status).toBe(400);
    expect((await upload(lia.email, "tab", "text/html")).status).toBe(400);
    expect((await upload(caio.email, "mic")).status).toBe(404);
    const rows = await database.pool.query("SELECT count(*)::int AS total FROM audio_chunks WHERE meeting_id = $1", [id]);
    expect(rows.rows[0].total).toBe(1);
  });

  it("adds the tab or the microphone to a recording that already started", async () => {
    const meetings = await import("@/app/api/meetings/route");
    const meeting = await import("@/app/api/meetings/[id]/route");
    const chunk = await import("@/app/api/meetings/[id]/chunk/route");
    process.env.DATA_DIR = `/tmp/aveia-test-data-${database.name}`;
    const created = await meetings.POST(
      new Request("http://aveia.test/api/meetings", { method: "POST", headers: { "x-auth-request-email": lia.email, "content-type": "application/json" }, body: JSON.stringify({ sources: [] }) }),
      { params: Promise.resolve({}) },
    );
    const { id } = (await created.json()) as { id: string };
    const patch = (email: string, body: unknown) =>
      meeting.PATCH(
        new Request(`http://aveia.test/api/meetings/${id}`, { method: "PATCH", headers: { "x-auth-request-email": email, "content-type": "application/json" }, body: JSON.stringify(body) }),
        { params: Promise.resolve({ id }) },
      );
    const sourcesOf = async () => (await database.pool.query("SELECT audio_sources FROM meetings WHERE id = $1", [id])).rows[0].audio_sources;
    expect((await patch(lia.email, { addSource: "tab" })).status).toBe(200);
    expect((await patch(lia.email, { addSource: "tab" })).status).toBe(200);
    expect(await sourcesOf()).toEqual(["tab"]);
    expect((await patch(caio.email, { addSource: "mic" })).status).toBe(404);
    const upload = await chunk.POST(
      new Request(`http://aveia.test/api/meetings/${id}/chunk?source=mic&at=${Date.now()}`, { method: "POST", headers: { "x-auth-request-email": lia.email, "content-type": "audio/webm;codecs=opus" }, body: new Uint8Array([1, 2, 3]) }),
      { params: Promise.resolve({ id }) },
    );
    expect(upload.status).toBe(200);
    expect(await sourcesOf()).toEqual(["tab", "mic"]);
    await endMeeting(database.pool, id, "stopped");
    expect((await patch(lia.email, { addSource: "mic" })).status).toBe(400);
  });
});
