import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFolder } from "@/lib/folders";
import { createPersonalFolder } from "@/lib/personal-folders";
import { loadPreparation } from "@/lib/preparations";
import { createDeviceToken } from "@/lib/users";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const BASE = "http://aveia.test";
const STARTS_AT = "2026-12-01T18:00:00.000Z";

async function call(modulePath: Promise<Record<string, unknown>>, method: string, url: string, email: string, body: unknown, params: Record<string, string> = {}): Promise<Response> {
  const handler = (await modulePath)[method] as Handler | undefined;
  if (!handler) throw new Error(`missing ${method}`);
  return handler(new Request(`${BASE}${url}`, { method, headers: { "x-auth-request-email": email, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve(params) });
}

describe.skipIf(!hasTestDatabase)("what the owner prepares before the meeting", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const previousEnv = { ...process.env };

  const prepare = (email: string, eventId: string, body: Record<string, unknown>) =>
    call(import("@/app/api/agenda/[event]/preparation/route"), "PUT", `/api/agenda/${eventId}/preparation`, email, { title: "Retro", startsAt: STARTS_AT, ...body }, { event: eventId });
  const record = async (email: string, body: Record<string, unknown>): Promise<string> => {
    const response = await call(import("@/app/api/meetings/route"), "POST", "/api/meetings", email, { sources: [], ...body });
    expect(response.status).toBe(201);
    return ((await response.json()) as { id: string }).id;
  };
  const meetingRow = async (meetingId: string) =>
    (
      await queryMeeting<{ title: string; on_end_folder_id: string | null; my_notes: string; folders: string[] }>(
        database.pool,
        `SELECT m.title, m.on_end_folder_id, n.my_notes,
           ARRAY(SELECT folder_id::text FROM personal_folder_meetings WHERE meeting_id = m.id ORDER BY folder_id) AS folders
         FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.id = $1`,
        [meetingId],
      )
    ).rows[0];

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_TOKEN_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("gives the notes, the folders and the team to the recording that starts from the page", async () => {
    const team = await createFolder(database.pool, lia.id, "Produto");
    const own = await createPersonalFolder(database.pool, lia.id, "Clientes");
    const someoneElses = await createPersonalFolder(database.pool, caio.id, "Do Caio");
    const saved = await prepare(lia.email, "evt-retro", { onEndChosen: true, onEndFolderId: team, personalFolderIds: [own.id, someoneElses.id, "nope"], myNotes: "Perguntar do piloto" });
    expect(saved.status).toBe(200);
    expect((await loadPreparation(database.pool, lia.id, "evt-retro"))?.personalFolderIds).toEqual([own.id]);

    const meetingId = await record(lia.email, { title: "Retro", calendarEventId: "evt-retro", onEndFolderId: null });
    expect(await meetingRow(meetingId)).toEqual({ title: "Retro", on_end_folder_id: team, my_notes: "Perguntar do piloto", folders: [own.id] });
    expect((await loadPreparation(database.pool, lia.id, "evt-retro"))?.meetingId).toBe(meetingId);
    expect((await prepare(lia.email, "evt-retro", { myNotes: "depois" })).status).toBe(409);

    const again = await record(lia.email, { title: "Retro", calendarEventId: "evt-retro" });
    expect(await meetingRow(again)).toMatchObject({ my_notes: "", folders: [] });
  });

  it("gives the preparation to the recording the desktop app starts for the same event", async () => {
    const own = await createPersonalFolder(database.pool, lia.id, "Escolas");
    await prepare(lia.email, "evt-app", { personalFolderIds: [own.id], myNotes: "Levar os números" });
    const { token } = await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app");
    const { POST } = await import("@/app/api/app/captions/route");
    const start = async (session: string, calendarEventId: unknown, title = "Planejamento") => {
      const response = await POST(
        new Request(`${BASE}/api/app/captions`, {
          method: "POST",
          headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
          body: JSON.stringify({ session, captions: true, inCall: true, lines: [], sentAt: Date.now(), command: "start", title, tab: 0, id: 1, calendarEventId }),
        }),
      );
      expect(response.status).toBe(200);
      return ((await response.json()) as { meetingId: string }).meetingId;
    };

    const wrongId = await start("sessao-errada", "../evt-app", "Outra reunião");
    expect(await meetingRow(wrongId)).toMatchObject({ my_notes: "", folders: [] });
    const meetingId = await start("sessao-certa", "evt-app");
    expect(await meetingRow(meetingId)).toMatchObject({ title: "Planejamento", my_notes: "Levar os números", folders: [own.id] });
    expect((await loadPreparation(database.pool, lia.id, "evt-app"))?.meetingId).toBe(meetingId);
  });

  it("keeps the team the recording asked for when the owner did not choose one before", async () => {
    const team = await createFolder(database.pool, lia.id, "Pesquisa");
    await prepare(lia.email, "evt-notes-only", { myNotes: "Só a pauta" });
    const meetingId = await record(lia.email, { calendarEventId: "evt-notes-only", onEndFolderId: team });
    expect(await meetingRow(meetingId)).toMatchObject({ on_end_folder_id: team, my_notes: "Só a pauta" });
  });

  it("keeps the meeting private when the owner chose only you", async () => {
    const team = await createFolder(database.pool, lia.id, "Diretoria");
    await prepare(lia.email, "evt-private", { onEndChosen: true, onEndFolderId: null });
    const meetingId = await record(lia.email, { calendarEventId: "evt-private", onEndFolderId: team });
    expect(await meetingRow(meetingId)).toMatchObject({ on_end_folder_id: null });
  });

  it("refuses a team the owner is not in, and an id that is not a calendar event", async () => {
    const othersTeam = await createFolder(database.pool, caio.id, "Engenharia");
    expect((await prepare(lia.email, "evt-team", { onEndChosen: true, onEndFolderId: othersTeam })).status).toBe(403);
    expect((await prepare(lia.email, "../evt", {})).status).toBe(404);
  });

  it("keeps each person's preparation apart", async () => {
    await prepare(lia.email, "evt-shared", { myNotes: "Da Lia" });
    await prepare(caio.email, "evt-shared", { myNotes: "Do Caio" });
    const meetingId = await record(caio.email, { calendarEventId: "evt-shared" });
    expect(await meetingRow(meetingId)).toMatchObject({ my_notes: "Do Caio" });
    expect((await loadPreparation(database.pool, lia.id, "evt-shared"))?.meetingId).toBeNull();
  });
});
