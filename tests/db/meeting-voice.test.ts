import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saveInvitees } from "@/lib/meeting-invitees";
import { createMeeting, endMeeting, moveMeetingToTrash, setMeetingState } from "@/lib/meetings";
import { createDeviceToken } from "@/lib/users";
import { queryMeeting, sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };

const BASE = "http://aveia.test";
const PLANILHA = "a planilha das turmas da tarde fica pronta na quinta";
const CADEIRAS = "eu levo as cadeiras da biblioteca para o pátio";

describe.skipIf(!hasTestDatabase)("who is behind an unnamed voice", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let liaToken: string;
  const previousEnv = { ...process.env };

  const site = async (method: "GET" | "DELETE", email: string, id: string, speaker: string) => {
    const route = await import("@/app/api/meetings/[id]/speakers/voice/route");
    const request = new Request(`${BASE}/api/meetings/${id}/speakers/voice?speaker=${encodeURIComponent(speaker)}`, { method, headers: { "x-auth-request-email": email } });
    return route[method](request, { params: Promise.resolve({ id }) });
  };

  const app = async (method: "GET" | "DELETE", token: string, id: string, speaker: string) => {
    const route = await import("@/app/api/app/meetings/[id]/speakers/voice/route");
    const request = new Request(`${BASE}/api/app/meetings/${id}/speakers/voice?speaker=${encodeURIComponent(speaker)}`, { method, headers: { authorization: `Bearer ${token}` } });
    return route[method](request, { params: Promise.resolve({ id }) });
  };

  const line = async (meetingId: string, key: string, source: string, speaker: string, seconds: number, text: string) => {
    await database.pool.query("INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, $2, now() - make_interval(secs => $3), $4, $5, $6)", [
      meetingId,
      key,
      600 - seconds,
      source,
      speaker,
      text,
    ]);
    await sealWrittenRows(database.pool, { meetingId });
  };

  const readyMeeting = async (title: string) => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title, source: "app" });
    await line(id, "m0", "mic", "Lia Moreira", 0, "bom dia, vamos começar pela agenda da feira");
    await line(id, "t1", "tab", "Pessoa 1", 5, PLANILHA);
    await line(id, "m1", "mic", "Pessoa 2", 9, PLANILHA);
    await line(id, "m2", "mic", "Pessoa 2", 20, CADEIRAS);
    await endMeeting(database.pool, id, "stopped");
    await setMeetingState(database.pool, id, "ready", null);
    return id;
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AI_GATEWAY_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    liaToken = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("shows a microphone voice with its own lines and the lines it repeated from the call", async () => {
    const id = await readyMeeting("Feira");
    const response = await site("GET", lia.email, id, "Pessoa 2");
    expect(response.status).toBe(200);
    const { voice } = await response.json();
    expect(voice).toMatchObject({ speaker: "Pessoa 2", source: "mic", lineCount: 2, firstKey: "m1", repeats: { count: 1, speaker: "Pessoa 1" }, invitees: [] });
    expect(voice.excerpts.map((excerpt: { key: string }) => excerpt.key)).toEqual(["m2"]);
    expect(voice.excerpts[0].before).toEqual({ speaker: "Pessoa 1", text: PLANILHA });

    expect((await site("GET", lia.email, id, "Pessoa 9")).status).toBe(404);
    expect((await site("GET", caio.email, id, "Pessoa 2")).status).toBe(404);
  });

  it("suggests invitees without a voice only for call voices", async () => {
    const id = await readyMeeting("Feira com convidados");
    await saveInvitees(database.pool, id, lia.email, [
      { name: "Caio Tavares", email: caio.email },
      { name: "Bruna Reis", email: "bruna.reis@exemplo.com" },
    ]);
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, user_id, email, origin) VALUES ($1, 'Caio Tavares', $2, $3, 'manual')", [id, caio.id, caio.email]);
    await sealWrittenRows(database.pool, { meetingId: id });

    const call = (await (await site("GET", lia.email, id, "Pessoa 1")).json()).voice;
    expect(call.source).toBe("call");
    expect(call.invitees).toEqual([{ userId: null, name: "Bruna Reis", email: "bruna.reis@exemplo.com", avatarUrl: null }]);
    expect((await (await site("GET", lia.email, id, "Pessoa 2")).json()).voice.invitees).toEqual([]);
  });

  it("drops the repeated lines from the site and keeps the voice's own lines", async () => {
    const id = await readyMeeting("Feira com eco");
    const response = await site("DELETE", lia.email, id, "Pessoa 2");
    expect(response.status).toBe(200);
    const body = await response.json();
    expect(body).toMatchObject({ removed: 1, notesChanged: false });
    expect(body.speakers.find((speaker: { speaker: string }) => speaker.speaker === "Pessoa 2").voice).toEqual({ source: "mic", sample: CADEIRAS });
    const lines = await queryMeeting(database.pool, "SELECT key FROM transcript_lines WHERE meeting_id = $1 ORDER BY key", [id]);
    expect(lines.rows.map((row) => row.key)).toEqual(["m0", "m2", "t1"]);
    expect((await (await site("DELETE", lia.email, id, "Pessoa 2")).json()).removed).toBe(0);
  });

  it("forgets the voice when every line it had was a repeat", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Só eco", source: "app" });
    await line(id, "t1", "tab", "Pessoa 1", 5, PLANILHA);
    await line(id, "m1", "mic", "Pessoa 2", 9, PLANILHA);
    await endMeeting(database.pool, id, "stopped");
    await setMeetingState(database.pool, id, "ready", null);
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, origin) VALUES ($1, 'Pessoa 2', 'ai')", [id]);
    await sealWrittenRows(database.pool, { meetingId: id });

    const body = await (await app("DELETE", liaToken, id, "Pessoa 2")).json();
    expect(body.removed).toBe(1);
    expect(body.speakers.map((speaker: { speaker: string }) => speaker.speaker)).toEqual(["Pessoa 1"]);
    expect((await queryMeeting(database.pool, "SELECT speaker FROM meeting_speakers WHERE meeting_id = $1", [id])).rows.filter((row) => row.speaker === "Pessoa 2")).toHaveLength(0);
  });

  it("serves the same details to the app and refuses changes while recording or in the trash", async () => {
    const id = await readyMeeting("Feira no app");
    const fromApp = await app("GET", liaToken, id, "Pessoa 2");
    expect(fromApp.status).toBe(200);
    expect((await fromApp.json()).voice.repeats).toEqual({ count: 1, speaker: "Pessoa 1" });

    const live = await createMeeting(database.pool, { ownerId: lia.id, title: "No ar", source: "app" });
    await line(live, "t1", "tab", "Pessoa 1", 5, PLANILHA);
    await line(live, "m1", "mic", "Pessoa 2", 9, PLANILHA);
    expect((await app("DELETE", liaToken, live, "Pessoa 2")).status).toBe(400);

    await moveMeetingToTrash(database.pool, id);
    expect((await site("DELETE", lia.email, id, "Pessoa 2")).status).toBe(403);
    expect((await site("DELETE", lia.email, await readyMeeting("Outra"), "Pessoa 9")).status).toBe(404);
  });
});
