import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { createMeeting, endMeeting, moveMeetingToTrash, saveGeneratedNotes, saveMyNotes, setMeetingSharing, upsertCaptionLines } from "@/lib/meetings";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type ListedMeeting = { id: string; title: string; startedAt: string; durationSeconds: number; owner: string; mine: boolean; state: string; summary: string | null; url: string };
type MeetingPage = { meetings: ListedMeeting[]; nextCursor: string | null };

const BASE = "http://aveia.test";
const BASE_TIME = Date.parse("2026-03-10T15:00:00.000Z");
const HOUR = 60 * 60 * 1000;

describe.skipIf(!hasTestDatabase)("rotas de biblioteca do app nativo", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let liaAppToken: string;
  let caioAppToken: string;
  let liaExtensionToken: string;
  let liaMcpToken: string;
  let privateId: string;
  let sharedId: string;
  let trashedId: string;
  const previousEnv = { ...process.env };

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  const getAgenda = async (headers: Record<string, string>) => {
    const { GET } = await import("@/app/api/app/agenda/route");
    return GET(new Request(`${BASE}/api/app/agenda`, { headers }));
  };

  const getList = async (headers: Record<string, string>, query = "") => {
    const { GET } = await import("@/app/api/app/meetings/route");
    return GET(new Request(`${BASE}/api/app/meetings${query}`, { headers }));
  };

  const getOne = async (headers: Record<string, string>, id: string) => {
    const { GET } = await import("@/app/api/app/meetings/[id]/route");
    return GET(new Request(`${BASE}/api/app/meetings/${id}`, { headers }), { params: Promise.resolve({ id }) });
  };

  const make = async (owner: Person, title: string, hoursAfter: number) => {
    const startedAt = new Date(BASE_TIME + hoursAfter * HOUR);
    const id = await createMeeting(database.pool, { ownerId: owner.id, title, source: "captions", now: startedAt });
    await saveMyNotes(database.pool, id, `rascunho de ${title}`);
    await upsertCaptionLines(database.pool, id, [{ key: `fala-${title}`, speaker: "Lia", text: `fala gravada de ${title}`, seenAt: startedAt.getTime() + 1000 }]);
    await endMeeting(database.pool, id, "stopped", new Date(startedAt.getTime() + 30 * 60 * 1000));
    await saveGeneratedNotes(
      database.pool,
      id,
      { summary: `resumo de ${title}`, sections: [{ title: "Decisões", items: [{ text: "seguir com o piloto", mine: true }] }], templateName: "Reunião de time", model: "fake" },
      null,
    );
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [id]);
    return id;
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "lia.moreira@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_PUBLIC_URL;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    delete process.env.AVEIA_TOKEN_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    liaAppToken = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    caioAppToken = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    liaExtensionToken = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    liaMcpToken = (await createDeviceToken(database.pool, lia.id, "Claude da Lia", "mcp")).token;
    const folderId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, folderId, lia, caio.email);
    privateId = await make(lia, "Privada", 0);
    sharedId = await make(lia, "Da pasta", 1);
    trashedId = await make(lia, "Na lixeira", 2);
    await setMeetingSharing(database.pool, sharedId, { visibility: "folder", folderId, shareTranscript: false });
    await setMeetingSharing(database.pool, trashedId, { visibility: "folder", folderId, shareTranscript: true });
    await moveMeetingToTrash(database.pool, trashedId);
    for (let index = 0; index < 4; index += 1) {
      await createMeeting(database.pool, { ownerId: lia.id, title: `Curta ${index}`, source: "captions", now: new Date(BASE_TIME + (10 + index) * HOUR) });
    }
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("aceita só o token do app: header do proxy forjado, token da extensão e do MCP dão 401", async () => {
    const forged = { "x-auth-request-email": lia.email };
    for (const headers of [forged, bearer(liaExtensionToken), bearer(liaMcpToken), {}]) {
      expect((await getAgenda(headers)).status).toBe(401);
      expect((await getList(headers)).status).toBe(401);
      const single = await getOne(headers, privateId);
      expect(single.status).toBe(401);
      expect(await single.json()).toMatchObject({ error: "unauthenticated" });
    }
  });

  it("agenda devolve unavailable quando o Google não está configurado", async () => {
    const response = await getAgenda(bearer(liaAppToken));
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ state: "unavailable", items: [] });
  });

  it("lista as reuniões da mais nova para a mais antiga, sem a lixeira, e pagina com nextCursor", async () => {
    const first = await getList(bearer(liaAppToken), "?limit=3");
    expect(first.status).toBe(200);
    const firstPage = (await first.json()) as MeetingPage;
    expect(firstPage.meetings.map((meeting) => meeting.title)).toEqual(["Curta 3", "Curta 2", "Curta 1"]);
    expect(firstPage.nextCursor).toEqual(expect.any(String));
    const second = (await (await getList(bearer(liaAppToken), `?limit=3&cursor=${firstPage.nextCursor}`)).json()) as MeetingPage;
    expect(second.meetings.map((meeting) => meeting.title)).toEqual(["Curta 0", "Da pasta", "Privada"]);
    expect(second.nextCursor).toBeNull();
    expect(second.meetings[1]).toEqual({
      id: sharedId,
      title: "Da pasta",
      sealed: false,
      startedAt: new Date(BASE_TIME + HOUR).toISOString(),
      durationSeconds: 1800,
      owner: "Lia Moreira",
      mine: true,
      state: "ready",
      summary: "resumo de Da pasta",
      url: `${BASE}/n/${sharedId}`,
    });
    const all = (await (await getList(bearer(liaAppToken))).json()) as MeetingPage;
    expect(all.meetings.map((meeting) => meeting.id)).not.toContain(trashedId);
  });

  it("colega vê só o que foi compartilhado e cursor ruim dá 400", async () => {
    const page = (await (await getList(bearer(caioAppToken))).json()) as MeetingPage;
    expect(page.meetings.map((meeting) => meeting.title)).toEqual(["Da pasta"]);
    expect(page.meetings[0]?.mine).toBe(false);
    const bad = await getList(bearer(caioAppToken), "?cursor=nao-e-cursor");
    expect(bad.status).toBe(400);
    expect(await bad.json()).toMatchObject({ error: "bad-cursor" });
  });

  it("abre a nota da dona com markdown e as anotações dela", async () => {
    const response = await getOne(bearer(liaAppToken), privateId);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({
      id: privateId,
      title: "Privada",
      url: `${BASE}/n/${privateId}`,
      startedAt: new Date(BASE_TIME).toISOString(),
      endedAt: new Date(BASE_TIME + 30 * 60 * 1000).toISOString(),
      durationSeconds: 1800,
      state: "ready",
      owner: "Lia Moreira",
      mine: true,
      summary: "resumo de Privada",
      markdown: "# Privada\n\nresumo de Privada\n\n## Decisões\n- seguir com o piloto\n\n## Minhas notas\n\nrascunho de Privada",
      transcriptAvailable: true,
    });
  });

  it("colega lê a compartilhada sem as anotações da dona e sem transcrição", async () => {
    const body = (await (await getOne(bearer(caioAppToken), sharedId)).json()) as Record<string, unknown>;
    expect(body).toMatchObject({ id: sharedId, mine: false, transcriptAvailable: false });
    expect(body.markdown).not.toContain("Minhas notas");
    expect(body.markdown).not.toContain("rascunho");
    expect(JSON.stringify(body)).not.toContain("fala gravada");
  });

  it("nem a dona recebe a transcrição pela rota da nota nem pela lista", async () => {
    const stored = await database.pool.query<{ n: number }>("SELECT count(*)::int AS n FROM transcript_lines WHERE meeting_id = $1", [sharedId]);
    expect(stored.rows[0]?.n).toBe(1);
    const own = await (await getOne(bearer(liaAppToken), privateId)).text();
    const list = await (await getList(bearer(liaAppToken))).text();
    const shared = await (await getList(bearer(caioAppToken))).text();
    for (const text of [own, list, shared]) expect(text).not.toContain("fala gravada");
  });

  it("dá 404 para reunião privada de outra pessoa, lixeira e id inválido", async () => {
    for (const [token, id] of [
      [caioAppToken, privateId],
      [liaAppToken, trashedId],
      [caioAppToken, trashedId],
      [liaAppToken, "nao-e-id"],
    ] as const) {
      const response = await getOne(bearer(token), id);
      expect(response.status).toBe(404);
      expect(await response.json()).toMatchObject({ error: "not-found" });
    }
  });
});
