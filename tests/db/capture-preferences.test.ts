import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { forgetAccess } from "@/lib/calendar/agenda";
import { saveConnection } from "@/lib/calendar/connections";
import { seal } from "@/lib/calendar/seal";
import { savePreferences } from "@/lib/preferences";
import { toneOf } from "@/lib/faces";
import { createDeviceToken } from "@/lib/users";
import { openRowsByMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("rotas das preferências de captura", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  let liaAppToken: string;
  let liaExtensionToken: string;
  let liaMcpToken: string;
  const previousEnv = { ...process.env };
  const context = { params: Promise.resolve({}) };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    liaAppToken = (await createDeviceToken(database.pool, lia.id, "Mac", "app")).token;
    liaExtensionToken = (await createDeviceToken(database.pool, lia.id, "Chrome", "extension")).token;
    liaMcpToken = (await createDeviceToken(database.pool, lia.id, "Claude", "mcp")).token;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  const webPut = async (email: string | null, body: unknown, extra: Record<string, string> = {}) => {
    const { PUT } = await import("@/app/api/preferences/capture/route");
    const headers: Record<string, string> = { "content-type": "application/json", ...extra };
    if (email) headers["x-auth-request-email"] = email;
    return PUT(new Request("http://aveia.test/api/preferences/capture", { method: "PUT", headers, body: JSON.stringify(body) }), context);
  };

  it("o site lê e grava só as preferências de quem está logado", async () => {
    const { GET } = await import("@/app/api/preferences/capture/route");
    const anonymous = await GET(new Request("http://aveia.test/api/preferences/capture"), context);
    expect(anonymous.status).toBe(401);
    const bearer = await GET(new Request("http://aveia.test/api/preferences/capture", { headers: { authorization: `Bearer ${liaAppToken}` } }), context);
    expect(bearer.status).toBe(401);

    const saved = await webPut(lia.email, { autoStart: true, mutedApps: ["zoom"], inactivityStopMinutes: 30 });
    expect(saved.status).toBe(200);
    expect(((await saved.json()) as { capture: Record<string, unknown> }).capture).toMatchObject({ autoStart: true, mutedApps: ["zoom"], inactivityStopMinutes: 30, meetingDetectionNotify: true });

    const caioView = await GET(new Request("http://aveia.test/api/preferences/capture", { headers: { "x-auth-request-email": caio.email } }), context);
    expect(((await caioView.json()) as { capture: Record<string, unknown> }).capture).toMatchObject({ autoStart: false, mutedApps: [] });
  });

  it("gravar de outro site é barrado e campo inválido dá 400 sem mexer no banco", async () => {
    const crossSite = await webPut(lia.email, { autoStart: false }, { "sec-fetch-site": "cross-site" });
    expect(crossSite.status).toBe(403);
    const invalid = await webPut(lia.email, { inactivityStopMinutes: 500 });
    expect(invalid.status).toBe(400);
    const row = await database.pool.query("SELECT preferences->'capture' AS capture FROM users WHERE id = $1", [lia.id]);
    expect(row.rows[0].capture).toMatchObject({ autoStart: true, inactivityStopMinutes: 30 });
  });

  it("gravar a captura não apaga a escolha de transcrição e vice-versa", async () => {
    await savePreferences(database.pool, lia.id, { transcriber: "server" });
    await webPut(lia.email, { consentMessage: "Estou gravando." });
    const row = await database.pool.query("SELECT preferences FROM users WHERE id = $1", [lia.id]);
    expect(row.rows[0].preferences.transcriber).toBe("server");
    expect(row.rows[0].preferences.capture).toMatchObject({ autoStart: true, consentMessage: "Estou gravando." });
  });

  it("o app lê e grava com a chave do app, e nenhuma outra identidade entra", async () => {
    const { GET, POST } = await import("@/app/api/app/preferences/route");
    const get = (headers: Record<string, string>) => GET(new Request("http://aveia.test/api/app/preferences", { headers }));
    expect((await get({ "x-auth-request-email": lia.email })).status).toBe(401);
    expect((await get({ authorization: `Bearer ${liaExtensionToken}` })).status).toBe(401);
    expect((await get({ authorization: `Bearer ${liaMcpToken}` })).status).toBe(401);

    const read = await get({ authorization: `Bearer ${liaAppToken}`, "x-auth-request-email": caio.email });
    expect(read.status).toBe(200);
    const body = (await read.json()) as { capture: Record<string, unknown> };
    expect(Object.keys(body.capture).sort()).toEqual(["agendaReminder", "autoStart", "consentAutoPostMeet", "consentMessage", "inactivityStopMinutes", "inactivityWarningSeconds", "meetingDetectionNotify", "mutedApps", "recurringSameTeam"]);
    expect(body.capture).toMatchObject({ autoStart: true, consentMessage: "Estou gravando.", inactivityWarningSeconds: 60 });

    const post = (headers: Record<string, string>, payload: unknown) =>
      POST(new Request("http://aveia.test/api/app/preferences", { method: "POST", headers: { "content-type": "application/json", ...headers }, body: JSON.stringify(payload) }));
    expect((await post({ "x-auth-request-email": lia.email }, { mutedApps: [] })).status).toBe(401);
    const muted = await post({ authorization: `Bearer ${liaAppToken}` }, { mutedApps: ["zoom", "slack"] });
    expect(muted.status).toBe(200);
    expect(((await muted.json()) as { capture: Record<string, unknown> }).capture).toMatchObject({ mutedApps: ["zoom", "slack"], autoStart: true });
    expect((await post({ authorization: `Bearer ${liaAppToken}` }, { autoStart: "sim" })).status).toBe(400);
    const { PUT } = await import("@/app/api/app/preferences/route");
    const viaPut = await PUT(new Request("http://aveia.test/api/app/preferences", { method: "PUT", headers: { "content-type": "application/json", authorization: `Bearer ${liaAppToken}` }, body: JSON.stringify({ mutedApps: ["zoom", "slack", "microphone"] }) }));
    expect(viaPut.status).toBe(200);
    expect(((await viaPut.json()) as { capture: Record<string, unknown> }).capture).toMatchObject({ mutedApps: ["zoom", "slack", "microphone"] });
    const forgedPut = await PUT(new Request("http://aveia.test/api/app/preferences", { method: "PUT", headers: { "content-type": "application/json", "x-auth-request-email": lia.email }, body: JSON.stringify({ mutedApps: [] }) }));
    expect(forgedPut.status).toBe(401);

    await post({ authorization: `Bearer ${liaAppToken}` }, { mutedApps: ["zoom", "slack"] });
    const caioRow = await database.pool.query("SELECT preferences FROM users WHERE id = $1", [caio.id]);
    expect(caioRow.rows[0].preferences.capture).toBeUndefined();
  });

  it("a extensão lê só o aviso de consentimento, com o token dela", async () => {
    const { GET } = await import("@/app/api/ext/preferences/route");
    const get = (headers: Record<string, string>) => GET(new Request("http://aveia.test/api/ext/preferences", { headers }));
    expect((await get({ "x-auth-request-email": lia.email })).status).toBe(401);
    expect((await get({ authorization: `Bearer ${liaAppToken}` })).status).toBe(401);
    expect((await get({ authorization: `Bearer ${liaMcpToken}` })).status).toBe(401);
    await webPut(lia.email, { consentAutoPostMeet: true });
    const read = await get({ authorization: `Bearer ${liaExtensionToken}`, "x-auth-request-email": caio.email });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ consent: { message: "Estou gravando.", autoPostMeet: true } });
  });

  it("parar por inatividade marca o motivo, e o corpo vazio continua valendo", async () => {
    const { createMeeting } = await import("@/lib/meetings");
    const { POST } = await import("@/app/api/meetings/[id]/stop/route");
    const stop = (id: string, body: unknown, email = lia.email) =>
      POST(new Request(`http://aveia.test/api/meetings/${id}/stop`, { method: "POST", headers: { "x-auth-request-email": email, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({ id }) });
    const quiet = await createMeeting(database.pool, { ownerId: lia.id, title: "Sem som", source: "audio" });
    expect((await stop(quiet, { reason: "inactivity" }, caio.email)).status).toBe(404);
    expect((await stop(quiet, { reason: "inactivity" })).status).toBe(200);
    const plain = await createMeeting(database.pool, { ownerId: lia.id, title: "Normal", source: "audio" });
    expect((await stop(plain, {})).status).toBe(200);
    const forged = await createMeeting(database.pool, { ownerId: lia.id, title: "Outro motivo", source: "audio" });
    expect((await stop(forged, { reason: "too-long" })).status).toBe(200);
    const rows = await openRowsByMeeting(
      database.pool,
      (await database.pool.query<{ meeting_id: string; title: string; ended_reason: string }>("SELECT id AS meeting_id, title, ended_reason FROM meetings WHERE id = ANY($1)", [[quiet, plain, forged]])).rows,
    );
    expect(rows.map(({ title, ended_reason }) => ({ title, ended_reason })).sort((a, b) => a.title.localeCompare(b.title))).toEqual([
      { title: "Normal", ended_reason: "stopped" },
      { title: "Outro motivo", ended_reason: "stopped" },
      { title: "Sem som", ended_reason: "inactivity" },
    ]);
  });

  it("a agenda de hoje para o aviso só responde a quem está logado", async () => {
    const { GET } = await import("@/app/api/calendar/upcoming/route");
    const get = (headers: Record<string, string>) => GET(new Request("http://aveia.test/api/calendar/upcoming", { headers }), context);
    expect((await get({})).status).toBe(401);
    expect((await get({ authorization: `Bearer ${liaAppToken}` })).status).toBe(401);
    const read = await get({ "x-auth-request-email": lia.email });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ state: "unavailable", items: [] });
  });

  it("a agenda do app só responde à chave do app", async () => {
    const { GET } = await import("@/app/api/app/agenda/route");
    const get = (headers: Record<string, string>) => GET(new Request("http://aveia.test/api/app/agenda", { headers }));
    expect((await get({ "x-auth-request-email": lia.email })).status).toBe(401);
    expect((await get({ authorization: `Bearer ${liaExtensionToken}` })).status).toBe(401);
    expect((await get({ authorization: `Bearer ${liaMcpToken}` })).status).toBe(401);
    const read = await get({ authorization: `Bearer ${liaAppToken}` });
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ state: "unavailable", items: [] });
  });

  it("a agenda do app manda a contagem de convidados, nunca nome nem e-mail deles", async () => {
    const key = randomBytes(32);
    process.env.GOOGLE_CLIENT_ID = "client-id";
    process.env.GOOGLE_CLIENT_SECRET = "client-secret";
    process.env.AVEIA_TOKEN_KEY = key.toString("base64");
    await saveConnection(database.pool, lia.id, "lia.google@exemplo.com", seal("refresh-lia", key));
    forgetAccess(lia.id);
    const start = new Date(Date.now() + 60 * 60_000).toISOString();
    const end = new Date(Date.now() + 2 * 60 * 60_000).toISOString();
    const fake = vi.fn(async (url: string) =>
      String(url).includes("/token")
        ? new Response(JSON.stringify({ access_token: "acesso", expires_in: 3600 }), { status: 200 })
        : new Response(
            JSON.stringify({
              items: [
                {
                  id: "evento-1",
                  summary: "Kickoff",
                  start: { dateTime: start },
                  end: { dateTime: end },
                  hangoutLink: "https://meet.google.com/abc-defg-hij",
                  attendees: [{ self: true, email: lia.email }, { email: "marina@fora.com", displayName: "Marina Fonseca" }],
                },
              ],
            }),
            { status: 200 },
          ),
    );
    vi.stubGlobal("fetch", fake);
    try {
      const { GET } = await import("@/app/api/app/agenda/route");
      const response = await GET(new Request("http://aveia.test/api/app/agenda", { headers: { authorization: `Bearer ${liaAppToken}` } }));
      expect(response.status).toBe(200);
      const text = await response.text();
      expect(text).not.toContain("marina@fora.com");
      expect(text).not.toContain("Marina Fonseca");
      expect(JSON.parse(text)).toEqual({
        state: "ready",
        googleEmail: "lia.google@exemplo.com",
        offset: 0,
        items: [
          {
            id: "evento-1",
            title: "Kickoff",
            startsAt: start,
            endsAt: end,
            joinUrl: "https://meet.google.com/abc-defg-hij",
            joinKind: "meet",
            others: 1,
            moment: "later",
            face: {
              people: [
                { initials: "LM", photoUrl: null, tone: "me" },
                { initials: "MF", photoUrl: null, tone: toneOf("Marina Fonseca") },
              ],
              rest: 0,
            },
          },
        ],
      });
    } finally {
      vi.unstubAllGlobals();
      delete process.env.GOOGLE_CLIENT_ID;
      delete process.env.GOOGLE_CLIENT_SECRET;
      delete process.env.AVEIA_TOKEN_KEY;
    }
  });

  it("reads the day asked in dia=N, up to 14 days each way", async () => {
    const key = randomBytes(32);
    process.env.GOOGLE_CLIENT_ID = "client-id";
    process.env.GOOGLE_CLIENT_SECRET = "client-secret";
    process.env.AVEIA_TOKEN_KEY = key.toString("base64");
    await saveConnection(database.pool, lia.id, "lia.google@exemplo.com", seal("refresh-lia", key));
    forgetAccess(lia.id);
    const asked: string[] = [];
    const fake = vi.fn(async (url: string) => {
      if (String(url).includes("/token")) return new Response(JSON.stringify({ access_token: "acesso", expires_in: 3600 }), { status: 200 });
      asked.push(new URL(String(url)).searchParams.get("timeMin") ?? "");
      return new Response(JSON.stringify({ items: [] }), { status: 200 });
    });
    vi.stubGlobal("fetch", fake);
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-12-16T15:00:00.000Z"));
    try {
      const { GET } = await import("@/app/api/app/agenda/route");
      const read = async (query: string) => (await GET(new Request(`http://aveia.test/api/app/agenda${query}`, { headers: { authorization: `Bearer ${liaAppToken}` } }))).json();
      expect(await read("")).toMatchObject({ state: "ready", offset: 0, items: [] });
      expect(await read("?dia=1")).toMatchObject({ offset: 1 });
      expect(await read("?dia=-99")).toMatchObject({ offset: -14 });
      expect(await read("?dia=amanha")).toMatchObject({ offset: 0 });
      const [today = 0, tomorrow = 0, farBack = 0, fallback = 0] = asked.map((value) => Date.parse(value));
      const day = 24 * 60 * 60_000;
      expect(asked).toHaveLength(4);
      expect(tomorrow - today).toBe(day);
      expect(today - farBack).toBe(14 * day);
      expect(fallback).toBe(today);
    } finally {
      vi.useRealTimers();
      vi.unstubAllGlobals();
      delete process.env.GOOGLE_CLIENT_ID;
      delete process.env.GOOGLE_CLIENT_SECRET;
      delete process.env.AVEIA_TOKEN_KEY;
    }
  });
});
