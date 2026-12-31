import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { createMeeting, endMeeting, listMeetingsForViewer, loadSidebar, readMeetingAs, saveGeneratedNotes, upsertCaptionLines } from "@/lib/meetings";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;

const BASE = "http://aveia.test";

describe.skipIf(!hasTestDatabase)("sharing a meeting with specific people", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let duda: Person;
  let teamId: string;
  let meetingId: string;
  const tokens = { lia: "", caio: "" };
  const previousEnv = { ...process.env };

  const site = async (email: string, path: string, method: string, load: () => Promise<Record<string, unknown>>, params: Record<string, string>, body?: unknown) => {
    const handler = (await load())[method] as Handler;
    const init: RequestInit = { method, headers: { "x-auth-request-email": email, "content-type": "application/json" } };
    if (body !== undefined) init.body = JSON.stringify(body);
    return handler(new Request(`${BASE}${path}`, init), { params: Promise.resolve(params) });
  };

  const app = async (token: string, path: string, method: string, load: () => Promise<Record<string, unknown>>, params: Record<string, string>, body?: unknown) => {
    const handler = (await load())[method] as Handler;
    const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
    if (body !== undefined) init.body = JSON.stringify(body);
    return handler(new Request(`${BASE}${path}`, init), { params: Promise.resolve(params) });
  };

  const shareFromSite = (email: string, id: string, body: unknown) => site(email, `/api/meetings/${id}/share`, "PUT", () => import("@/app/api/meetings/[id]/share/route"), { id }, body);
  const searchFromSite = (email: string, query: string) => site(email, `/api/people?q=${encodeURIComponent(query)}`, "GET", () => import("@/app/api/people/route"), {});
  const shares = async (id: string) => (await database.pool.query<{ email: string }>("SELECT email FROM meeting_shares WHERE meeting_id = $1 ORDER BY email", [id])).rows.map((row) => row.email);

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin.aveia@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_PUBLIC_URL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    duda = await insertUser(database.pool, "duda.rocha@exemplo.com", "Duda Rocha");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    const admin = await insertUser(database.pool, "admin.aveia@exemplo.com", "Admin");
    teamId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, teamId, admin, duda.email);
    await database.pool.query(
      `INSERT INTO directory_people (email, name, photo_url) VALUES
         ('rui.prado@exemplo.com', 'Rui Prado', 'https://fotos.exemplo.com/rui.png'),
         ('caio.tavares@exemplo.com', 'Caio Tavares', NULL),
         ('rita.lopes@fora.com', 'Rita Lopes', NULL)`,
    );
    meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento do trimestre", source: "captions" });
    await upsertCaptionLines(database.pool, meetingId, [{ key: "a", speaker: "Caio Tavares", text: "a palavra tangerina", seenAt: 1_760_000_000_000 }]);
    await endMeeting(database.pool, meetingId, "stopped");
    await saveGeneratedNotes(database.pool, meetingId, { summary: "resumo do trimestre", sections: [], templateName: "Reunião de time", model: "fake" }, null);
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [meetingId]);
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("refuses an empty list, a person outside the organization and an invalid e-mail", async () => {
    for (const emails of [[], ["rita.lopes@fora.com"], ["nao-e-email"], undefined]) {
      const response = await shareFromSite(lia.email, meetingId, { visibility: "people", folderId: null, emails });
      expect(response.status).toBe(400);
    }
    const onlyOwner = await shareFromSite(lia.email, meetingId, { visibility: "people", folderId: null, emails: [lia.email] });
    expect(onlyOwner.status).toBe(400);
    expect(await shares(meetingId)).toEqual([]);
  });

  it("lets only the owner choose people", async () => {
    const response = await shareFromSite(caio.email, meetingId, { visibility: "people", folderId: null, emails: [caio.email] });
    expect(response.status).toBe(404);
  });

  it("saves the chosen people in lower case, once each, without the owner", async () => {
    const response = await shareFromSite(lia.email, meetingId, { visibility: "people", folderId: null, emails: ["Caio.Tavares@exemplo.com", "rui.prado@exemplo.com", caio.email, lia.email] });
    expect(response.status).toBe(200);
    expect(await shares(meetingId)).toEqual(["caio.tavares@exemplo.com", "rui.prado@exemplo.com"]);
    const row = await database.pool.query("SELECT visibility, folder_id FROM meetings WHERE id = $1", [meetingId]);
    expect(row.rows[0]).toEqual({ visibility: "people", folder_id: null });
  });

  it("gives a chosen person the note, the transcript, the shared list, the search and the sidebar count", async () => {
    const found = await readMeetingAs(database.pool, meetingId, { id: caio.id, email: caio.email });
    expect(found?.access).toMatchObject({ role: "people", canRead: true, canReadTranscript: true, canEdit: false, canReadOwnerNotes: false });
    const shared = await listMeetingsForViewer(database.pool, { id: caio.id, email: caio.email }, { kind: "shared" });
    expect(shared.map((item) => item.id)).toEqual([meetingId]);
    const searched = await listMeetingsForViewer(database.pool, { id: caio.id, email: caio.email }, { kind: "all" }, "tangerina");
    expect(searched.map((item) => item.id)).toEqual([meetingId]);
    const sidebar = await loadSidebar(database.pool, { id: caio.id, email: caio.email });
    expect(sidebar.sharedCount).toBe(1);
  });

  it("keeps out whoever was not chosen, even a member of the owner's team", async () => {
    expect(await readMeetingAs(database.pool, meetingId, { id: duda.id, email: duda.email })).toBeNull();
    const shared = await listMeetingsForViewer(database.pool, { id: duda.id, email: duda.email }, { kind: "shared" });
    expect(shared).toEqual([]);
  });

  it("removes access at once when a person is taken off the list", async () => {
    const response = await shareFromSite(lia.email, meetingId, { visibility: "people", folderId: null, emails: ["rui.prado@exemplo.com"] });
    expect(response.status).toBe(200);
    expect(await shares(meetingId)).toEqual(["rui.prado@exemplo.com"]);
    expect(await readMeetingAs(database.pool, meetingId, { id: caio.id, email: caio.email })).toBeNull();
  });

  it("clears the chosen people when the note goes back to another visibility", async () => {
    const response = await shareFromSite(lia.email, meetingId, { visibility: "folder", folderId: teamId });
    expect(response.status).toBe(200);
    expect(await shares(meetingId)).toEqual([]);
  });

  it("finds people of the organization in the directory, once each and only from allowed domains", async () => {
    const response = await searchFromSite(lia.email, "r");
    expect(response.status).toBe(200);
    const short = (await response.json()) as { people: unknown[] };
    expect(short.people).toEqual([]);
    const people = ((await (await searchFromSite(lia.email, "ru")).json()) as { people: { userId: string; email: string; name: string; avatarUrl: string | null }[] }).people;
    expect(people).toEqual([{ userId: "directory:rui.prado@exemplo.com", email: "rui.prado@exemplo.com", name: "Rui Prado", avatarUrl: "https://fotos.exemplo.com/rui.png" }]);
    const outside = ((await (await searchFromSite(lia.email, "rita")).json()) as { people: unknown[] }).people;
    expect(outside).toEqual([]);
    const caioFound = ((await (await searchFromSite(lia.email, "caio")).json()) as { people: { userId: string }[] }).people;
    expect(caioFound.map((person) => person.userId)).toEqual([caio.id]);
  });

  it("names a voice after a directory person picked by the id the search gave", async () => {
    const response = await site(lia.email, `/api/meetings/${meetingId}/speakers`, "PUT", () => import("@/app/api/meetings/[id]/speakers/route"), { id: meetingId }, { from: "Caio Tavares", userId: "directory:rui.prado@exemplo.com" });
    expect(response.status).toBe(200);
    const row = await database.pool.query("SELECT email, user_id FROM meeting_speakers WHERE meeting_id = $1", [meetingId]);
    expect(row.rows).toEqual([{ email: "rui.prado@exemplo.com", user_id: null }]);
  });

  it("answers the desktop app with the chosen people, the share flag and the list label", async () => {
    const response = await app(tokens.lia, `/api/app/meetings/${meetingId}/share`, "PUT", () => import("@/app/api/app/meetings/[id]/share/route"), { id: meetingId }, { visibility: "people", folderId: null, emails: [caio.email, "rui.prado@exemplo.com"] });
    expect(response.status).toBe(200);
    const owner = (await (await app(tokens.lia, `/api/app/meetings/${meetingId}/note`, "GET", () => import("@/app/api/app/meetings/[id]/note/route"), { id: meetingId })).json()) as Record<string, unknown>;
    expect(owner.canShareWithPeople).toBe(true);
    expect(owner.sharePeople).toEqual([
      { email: "caio.tavares@exemplo.com", name: "Caio Tavares", avatarUrl: null, canRemove: true },
      { email: "rui.prado@exemplo.com", name: "Rui Prado", avatarUrl: "https://fotos.exemplo.com/rui.png", canRemove: true },
    ]);
    expect((owner.meeting as { visibility: string }).visibility).toBe("people");
    const chosen = (await (await app(tokens.caio, `/api/app/meetings/${meetingId}/note`, "GET", () => import("@/app/api/app/meetings/[id]/note/route"), { id: meetingId })).json()) as Record<string, unknown>;
    expect((chosen.access as { role: string }).role).toBe("people");
    expect(chosen.canShareWithPeople).toBe(false);
    expect(chosen.sharePeople).toEqual([]);
    const feed = (await (await app(tokens.lia, "/api/app/feed?view=all", "GET", () => import("@/app/api/app/feed/route"), {})).json()) as { meetings: { id: string; sharedWithLabel?: string; chip: { label: string } }[] };
    const item = feed.meetings.find((meeting) => meeting.id === meetingId);
    expect(item?.sharedWithLabel).toBe("Caio Tavares e Rui Prado");
    expect(item?.chip.label).toBe("Pessoas específicas");
  });

  it("accepts the new visibility in the database and nothing beyond it", async () => {
    await expect(database.pool.query("UPDATE meetings SET visibility = 'everyone' WHERE id = $1", [meetingId])).rejects.toThrow();
    await expect(database.pool.query("INSERT INTO meeting_shares (meeting_id, email) VALUES ($1, 'Upper@exemplo.com')", [meetingId])).rejects.toThrow();
  });
});
