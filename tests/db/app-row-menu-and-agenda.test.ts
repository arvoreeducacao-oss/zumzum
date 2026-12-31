import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { createMeeting, endMeeting, setMeetingSharing, upsertCaptionLines } from "@/lib/meetings";
import { attachPreparation, loadPreparation, savePreparation } from "@/lib/preparations";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type FeedRow = { id: string; peopleLine: string; face: { people: { initials: string; tone: string }[]; rest: number }; accessHeader: { kind: string; label: string; detail: string; face: unknown } };
type NoteView = { participants: { name: string; email: string | null; added: boolean }[]; canEditParticipants: boolean };

const BASE = "http://aveia.test";
const EVENT_ID = "evt42abc";

const MODULES = {
  participants: () => import("@/app/api/app/meetings/[id]/participants/route"),
  note: () => import("@/app/api/app/meetings/[id]/note/route"),
  feed: () => import("@/app/api/app/feed/route"),
  agendaEvent: () => import("@/app/api/app/agenda/[event]/route"),
  preparation: () => import("@/app/api/app/agenda/[event]/preparation/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, options: { params?: Record<string, string>; body?: unknown; path?: string } = {}): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler | undefined;
  if (!handler) throw new Error(`${name} does not export ${method}`);
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return handler(new Request(`${BASE}${options.path ?? "/api/app/x"}`, init), { params: Promise.resolve(options.params ?? {}) });
}

describe.skipIf(!hasTestDatabase)("the desktop app reaches what the site has in part 9a", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let bruna: Person;
  const tokens = { lia: "", caio: "", liaExtension: "" };
  let teamMeetingId: string;
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin.aveia@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_PUBLIC_URL;
    delete process.env.AVEIA_TOKEN_KEY;
    delete process.env.GOOGLE_CLIENT_ID;
    delete process.env.GOOGLE_CLIENT_SECRET;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    bruna = await insertUser(database.pool, "bruna.reis@exemplo.com", "Bruna Reis");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    const admin = await insertUser(database.pool, "admin.aveia@exemplo.com", "Admin");
    const teamId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, teamId, admin, caio.email);
    await addFolderMemberByEmail(database.pool, teamId, admin, bruna.email);
    const startedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    teamMeetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento do trimestre", source: "captions", now: startedAt });
    await upsertCaptionLines(database.pool, teamMeetingId, [
      { key: "lia-1", speaker: "Lia Moreira", text: "Vamos começar", seenAt: startedAt.getTime() + 1000 },
      { key: "caio-1", speaker: "Caio Tavares", text: "Trouxe os números", seenAt: startedAt.getTime() + 2000 },
    ]);
    await endMeeting(database.pool, teamMeetingId, "stopped", new Date(startedAt.getTime() + 30 * 60 * 1000));
    await setMeetingSharing(database.pool, teamMeetingId, { visibility: "folder", folderId: teamId, shareTranscript: true });
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("gives each feed row the names of who took part and what the row menu says about access", async () => {
    const response = await call("feed", "GET", tokens.lia, { path: "/api/app/feed?view=all" });
    expect(response.status).toBe(200);
    const row = ((await response.json()) as { meetings: FeedRow[] }).meetings.find((meeting) => meeting.id === teamMeetingId);
    expect(row?.peopleLine).toBe("Caio Tavares");
    expect(row?.face.people.map((person) => person.initials)).toEqual(["CT"]);
    expect(row?.accessHeader).toMatchObject({ kind: "team", label: "Time Produto", detail: "3 pessoas veem esta nota" });
    expect(row?.accessHeader.face).not.toBeNull();
  });

  it("lets the owner add and remove a person from who took part, through the app token only", async () => {
    const params = { id: teamMeetingId };
    expect((await call("participants", "POST", tokens.liaExtension, { params, body: { email: bruna.email } })).status).toBe(401);
    expect((await call("participants", "POST", tokens.caio, { params, body: { email: bruna.email } })).status).toBe(403);

    const added = await call("participants", "POST", tokens.lia, { params, body: { email: bruna.email } });
    expect(added.status).toBe(201);
    const ownerView = (await (await call("note", "GET", tokens.lia, { params })).json()) as NoteView;
    expect(ownerView.canEditParticipants).toBe(true);
    expect(ownerView.participants.find((person) => person.email === bruna.email)).toMatchObject({ name: "Bruna Reis", added: true });

    const teammateView = (await (await call("note", "GET", tokens.caio, { params })).json()) as NoteView;
    expect(teammateView.canEditParticipants).toBe(false);
    expect(teammateView.participants.every((person) => person.email === null)).toBe(true);

    expect((await call("participants", "DELETE", tokens.caio, { params, body: { email: bruna.email } })).status).toBe(403);
    expect((await call("participants", "DELETE", tokens.lia, { params, body: { email: bruna.email } })).status).toBe(200);
    const after = (await (await call("note", "GET", tokens.lia, { params })).json()) as NoteView;
    expect(after.participants.some((person) => person.email === bruna.email)).toBe(false);
  });

  it("saves what the owner prepares before the meeting, through the app token only", async () => {
    const body = { title: "Retro", startsAt: "2026-12-01T18:00:00.000Z", onEndChosen: false, onEndFolderId: null, personalFolderIds: [], myNotes: "perguntar do piloto" };
    expect((await call("preparation", "PUT", tokens.liaExtension, { params: { event: EVENT_ID }, body })).status).toBe(401);
    expect((await call("preparation", "PUT", tokens.lia, { params: { event: "evt/../42" }, body })).status).toBe(404);
    expect((await call("preparation", "PUT", tokens.lia, { params: { event: EVENT_ID }, body })).status).toBe(200);
    expect((await loadPreparation(database.pool, lia.id, EVENT_ID))?.myNotes).toBe("perguntar do piloto");
    expect(await loadPreparation(database.pool, caio.id, EVENT_ID)).toBeNull();
  });

  it("tells the app to open the note when the event was already recorded, and answers 404 when the calendar cannot find the event", async () => {
    const recordedEvent = "evt43abc";
    await savePreparation(database.pool, lia.id, recordedEvent, { title: "Daily", startsAt: null, onEndChosen: false, onEndFolderId: null, personalFolderIds: [], myNotes: "" });
    await attachPreparation(database.pool, lia.id, recordedEvent, teamMeetingId);
    const recorded = await call("agendaEvent", "GET", tokens.lia, { params: { event: recordedEvent } });
    expect(await recorded.json()).toEqual({ state: "recorded", meetingId: teamMeetingId });

    expect((await call("agendaEvent", "GET", tokens.lia, { params: { event: "evt44abc" } })).status).toBe(404);
    expect((await call("agendaEvent", "GET", tokens.liaExtension, { params: { event: "evt44abc" } })).status).toBe(401);
    expect((await call("agendaEvent", "GET", tokens.lia, { params: { event: "evt/../44" } })).status).toBe(404);
  });
});
