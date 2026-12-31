import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { createMeeting, endMeeting, setMeetingSharing } from "@/lib/meetings";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type FolderChoice = { id: string; name: string; meetingCount: number; holdsMeeting: boolean };
type TeamPage = {
  team: { id: string; name: string; isPublic: boolean; isMember: boolean; meetingCount: number };
  viewerId: string;
  viewerIsAdmin: boolean;
  canEditGlossary: boolean;
  glossaryLimits: { termChars: number; noteChars: number };
  members: { userId: string; name: string; email: string; initials: string }[];
  glossary: { id: string; term: string; note: string }[];
};

const BASE = "http://aveia.test";

const MODULES = {
  folders: () => import("@/app/api/app/personal-folders/route"),
  folder: () => import("@/app/api/app/personal-folders/[id]/route"),
  folderMeetings: () => import("@/app/api/app/personal-folders/[id]/meetings/route"),
  folderMeeting: () => import("@/app/api/app/personal-folders/[id]/meetings/[meetingId]/route"),
  teams: () => import("@/app/api/app/folders/route"),
  team: () => import("@/app/api/app/folders/[id]/route"),
  teamMembers: () => import("@/app/api/app/folders/[id]/members/route"),
  teamGlossary: () => import("@/app/api/app/folders/[id]/glossary/route"),
  teamTerm: () => import("@/app/api/app/folders/[id]/glossary/[termId]/route"),
  sidebar: () => import("@/app/api/app/sidebar/route"),
  feed: () => import("@/app/api/app/feed/route"),
  note: () => import("@/app/api/app/meetings/[id]/note/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, options: { params?: Record<string, string>; body?: unknown; path?: string } = {}): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler | undefined;
  if (!handler) throw new Error(`${name} does not export ${method}`);
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return handler(new Request(`${BASE}${options.path ?? "/api/app/x"}`, init), { params: Promise.resolve(options.params ?? {}) });
}

describe.skipIf(!hasTestDatabase)("the desktop app reaches folders and teams like the site in part 9b", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let admin: Person;
  const tokens = { lia: "", caio: "", admin: "", liaExtension: "" };
  let liaMeetingId: string;
  let teamId: string;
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
    admin = await insertUser(database.pool, "admin.aveia@exemplo.com", "Admin ZumZum");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.admin = (await createDeviceToken(database.pool, admin.id, "Mac do admin", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    teamId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, teamId, admin, lia.email);
    const startedAt = new Date(Date.now() - 2 * 60 * 60 * 1000);
    liaMeetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Entrevista com professora", source: "captions", now: startedAt });
    await endMeeting(database.pool, liaMeetingId, "stopped", new Date(startedAt.getTime() + 20 * 60 * 1000));
    await setMeetingSharing(database.pool, liaMeetingId, { visibility: "folder", folderId: teamId, shareTranscript: true });
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("creates, fills, lists, renames and deletes a personal folder through the app token only", async () => {
    const body = { name: "Entrevistas com professores", meetingId: liaMeetingId };
    expect((await call("folders", "POST", tokens.liaExtension, { body })).status).toBe(401);
    const created = await call("folders", "POST", tokens.lia, { body });
    expect(created.status).toBe(201);
    const { id: folderId } = (await created.json()) as { id: string };

    const choices = await call("folders", "GET", tokens.lia, { path: `/api/app/personal-folders?meetingId=${liaMeetingId}` });
    expect(((await choices.json()) as { folders: FolderChoice[] }).folders).toEqual([
      { id: folderId, name: "Entrevistas com professores", meetingCount: 1, holdsMeeting: true },
    ]);

    const sidebar = (await (await call("sidebar", "GET", tokens.lia)).json()) as { personalFolders: { id: string; name: string; meetingCount: number }[] };
    expect(sidebar.personalFolders).toEqual([{ id: folderId, name: "Entrevistas com professores", meetingCount: 1 }]);

    const note = (await (await call("note", "GET", tokens.lia, { params: { id: liaMeetingId } })).json()) as { personalFolders: FolderChoice[] };
    expect(note.personalFolders.map((folder) => [folder.id, folder.holdsMeeting])).toEqual([[folderId, true]]);

    const feed = await call("feed", "GET", tokens.lia, { path: `/api/app/feed?personalFolderId=${folderId}` });
    const listed = (await feed.json()) as { heading: string; meetings: { id: string }[] };
    expect(listed.heading).toBe("Entrevistas com professores");
    expect(listed.meetings.map((meeting) => meeting.id)).toEqual([liaMeetingId]);
    expect((await call("feed", "GET", tokens.caio, { path: `/api/app/feed?personalFolderId=${folderId}` })).status).toBe(404);

    expect((await call("folder", "PATCH", tokens.caio, { params: { id: folderId }, body: { name: "Minhas" } })).status).toBe(404);
    expect((await call("folder", "PATCH", tokens.lia, { params: { id: folderId }, body: { name: "Professores" } })).status).toBe(200);

    const meetingParams = { id: folderId, meetingId: liaMeetingId };
    expect((await call("folderMeeting", "DELETE", tokens.lia, { params: meetingParams })).status).toBe(200);
    const emptied = (await (await call("feed", "GET", tokens.lia, { path: `/api/app/feed?personalFolderId=${folderId}` })).json()) as { heading: string; meetings: unknown[] };
    expect(emptied).toMatchObject({ heading: "Professores", meetings: [] });
    expect((await call("folderMeetings", "POST", tokens.lia, { params: { id: folderId }, body: { meetingId: liaMeetingId } })).status).toBe(200);

    expect((await call("folder", "DELETE", tokens.caio, { params: { id: folderId } })).status).toBe(404);
    expect((await call("folder", "DELETE", tokens.lia, { params: { id: folderId } })).status).toBe(200);
    const after = (await (await call("sidebar", "GET", tokens.lia)).json()) as { personalFolders: unknown[] };
    expect(after.personalFolders).toEqual([]);
  });

  it("shows the team page to who can see the team, with what each one can change", async () => {
    expect((await call("team", "GET", tokens.liaExtension, { params: { id: teamId } })).status).toBe(401);
    expect((await call("team", "GET", tokens.caio, { params: { id: teamId } })).status).toBe(404);

    const member = (await (await call("team", "GET", tokens.lia, { params: { id: teamId } })).json()) as TeamPage;
    expect(member.team).toMatchObject({ name: "Produto", isPublic: false, isMember: true, meetingCount: 1 });
    expect(member).toMatchObject({ viewerId: lia.id, viewerIsAdmin: false, canEditGlossary: true, glossaryLimits: { termChars: 60, noteChars: 200 } });
    expect(member.members.map((person) => [person.name, person.initials])).toEqual([["Lia Moreira", "LM"]]);

    const adminView = (await (await call("team", "GET", tokens.admin, { params: { id: teamId } })).json()) as TeamPage;
    expect(adminView).toMatchObject({ viewerIsAdmin: true, canEditGlossary: true });
    expect(adminView.team.isMember).toBe(false);
  });

  it("lets only who administers create, rename, open and archive a team from the app", async () => {
    expect((await call("teams", "GET", tokens.lia)).status).toBe(403);
    expect((await call("teams", "POST", tokens.lia, { body: { name: "Comercial" } })).status).toBe(403);
    expect((await call("team", "PATCH", tokens.lia, { params: { id: teamId }, body: { name: "Produto e Design" } })).status).toBe(403);

    const created = await call("teams", "POST", tokens.admin, { body: { name: "Comercial", isPublic: false } });
    expect(created.status).toBe(201);
    const { id: newTeamId } = (await created.json()) as { id: string };
    const listed = (await (await call("teams", "GET", tokens.admin)).json()) as { teams: { id: string; name: string; isPublic: boolean; memberCount: number; meetingCount: number }[] };
    expect(listed.teams).toEqual([
      { id: newTeamId, name: "Comercial", isPublic: false, memberCount: 0, meetingCount: 0 },
      { id: teamId, name: "Produto", isPublic: false, memberCount: 1, meetingCount: 1 },
    ]);

    expect((await call("team", "PATCH", tokens.admin, { params: { id: newTeamId }, body: { name: "Vendas", isPublic: true } })).status).toBe(200);
    const publicTeam = (await (await call("team", "GET", tokens.caio, { params: { id: newTeamId } })).json()) as TeamPage;
    expect(publicTeam.team).toMatchObject({ name: "Vendas", isPublic: true, isMember: false });
    expect(publicTeam.canEditGlossary).toBe(false);

    expect((await call("team", "DELETE", tokens.lia, { params: { id: newTeamId } })).status).toBe(403);
    expect((await call("team", "DELETE", tokens.admin, { params: { id: newTeamId } })).status).toBe(200);
    expect((await call("team", "GET", tokens.caio, { params: { id: newTeamId } })).status).toBe(404);
  });

  it("adds and removes people and glossary terms with the site rules", async () => {
    const params = { id: teamId };
    expect((await call("teamMembers", "POST", tokens.lia, { params, body: { email: caio.email } })).status).toBe(403);
    const added = await call("teamMembers", "POST", tokens.admin, { params, body: { email: caio.email } });
    expect(added.status).toBe(201);
    expect(((await added.json()) as { member: { userId: string } }).member.userId).toBe(caio.id);

    const term = await call("teamGlossary", "POST", tokens.caio, { params, body: { term: "Órbita", note: "com acento" } });
    expect(term.status).toBe(201);
    const { term: saved } = (await term.json()) as { term: { id: string } };
    const glossary = (await (await call("teamGlossary", "GET", tokens.lia, { params })).json()) as { terms: { term: string }[] };
    expect(glossary.terms.map((item) => item.term)).toEqual(["Órbita"]);

    expect((await call("teamMembers", "DELETE", tokens.lia, { params, body: { userId: caio.id } })).status).toBe(403);
    expect((await call("teamMembers", "DELETE", tokens.caio, { params, body: { userId: caio.id } })).status).toBe(200);
    expect((await call("team", "GET", tokens.caio, { params })).status).toBe(404);

    expect((await call("teamTerm", "DELETE", tokens.lia, { params: { id: teamId, termId: saved.id } })).status).toBe(200);
    expect((await call("teamTerm", "DELETE", tokens.lia, { params: { id: teamId, termId: saved.id } })).status).toBe(404);
  });
});
