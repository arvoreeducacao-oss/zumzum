import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder, removeFolderMember, teamFolderExists } from "@/lib/folders";
import { createMeeting, listMeetingsForViewer, moveMeetingToTrash, setMeetingSharing } from "@/lib/meetings";
import {
  addMeetingToPersonalFolder,
  createPersonalFolder,
  deletePersonalFolder,
  listPersonalFolderChoices,
  listPersonalFolders,
  removeMeetingFromPersonalFolder,
  renamePersonalFolder,
} from "@/lib/personal-folders";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

type Person = { id: string; email: string; name: string };

describe.skipIf(!hasTestDatabase)("personal folders", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let dani: Person;
  const previousEnv = { ...process.env };

  const viewerOf = (person: Person) => ({ id: person.id, email: person.email });

  const folderMeetingIds = async (person: Person, folderId: string) =>
    (await listMeetingsForViewer(database.pool, viewerOf(person), { kind: "personal-folder", folderId })).map((item) => item.id);

  const countOf = async (person: Person, folderId: string) =>
    (await listPersonalFolders(database.pool, viewerOf(person))).find((folder) => folder.id === folderId)?.meetingCount;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    dani = await insertUser(database.pool, "dani.prado@exemplo.com", "Dani Prado");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("reuses the folder when the name differs only by case, accents or spaces", async () => {
    const first = await createPersonalFolder(database.pool, lia.id, "  Reuniões   de Ciclo ");
    const again = await createPersonalFolder(database.pool, lia.id, "reunioes de ciclo");
    const fromCaio = await createPersonalFolder(database.pool, caio.id, "Reuniões de Ciclo");
    expect(first.created).toBe(true);
    expect(again).toEqual({ id: first.id, created: false });
    expect(fromCaio.created).toBe(true);
    expect(fromCaio.id).not.toBe(first.id);
    const names = (await listPersonalFolders(database.pool, viewerOf(lia))).map((folder) => folder.name);
    expect(names).toContain("Reuniões de Ciclo");
  });

  it("rejects an empty name and a rename onto another folder of the same owner", async () => {
    await expect(createPersonalFolder(database.pool, lia.id, "   ")).rejects.toMatchObject({ status: 400 });
    const clients = await createPersonalFolder(database.pool, lia.id, "Clientes");
    const schools = await createPersonalFolder(database.pool, lia.id, "Escolas");
    await expect(renamePersonalFolder(database.pool, schools.id, lia.id, "clientes")).rejects.toMatchObject({ status: 400 });
    await expect(renamePersonalFolder(database.pool, clients.id, caio.id, "Outro nome")).rejects.toMatchObject({ status: 404 });
    await renamePersonalFolder(database.pool, clients.id, lia.id, "Clientes 2026");
    const names = (await listPersonalFolders(database.pool, viewerOf(lia))).map((folder) => folder.name);
    expect(names).toContain("Clientes 2026");
  });

  it("holds the owner's meetings and meetings shared with her, and refuses the rest", async () => {
    const folder = await createPersonalFolder(database.pool, lia.id, "Leitura");
    const own = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento", source: "captions" });
    const byLink = await createMeeting(database.pool, { ownerId: caio.id, title: "Retro", source: "captions" });
    await setMeetingSharing(database.pool, byLink, { visibility: "link", folderId: null, shareTranscript: false });
    const privateToCaio = await createMeeting(database.pool, { ownerId: caio.id, title: "Particular", source: "captions" });

    await addMeetingToPersonalFolder(database.pool, folder.id, own, viewerOf(lia));
    await addMeetingToPersonalFolder(database.pool, folder.id, own, viewerOf(lia));
    await addMeetingToPersonalFolder(database.pool, folder.id, byLink, viewerOf(lia));
    await expect(addMeetingToPersonalFolder(database.pool, folder.id, privateToCaio, viewerOf(lia))).rejects.toMatchObject({ status: 404 });
    await expect(addMeetingToPersonalFolder(database.pool, folder.id, own, viewerOf(caio))).rejects.toMatchObject({ status: 404 });

    expect(new Set(await folderMeetingIds(lia, folder.id))).toEqual(new Set([own, byLink]));
    expect(await countOf(lia, folder.id)).toBe(2);
    expect(await folderMeetingIds(caio, folder.id)).toEqual([]);
  });

  it("hides a meeting the owner can no longer open, and shows it again when access returns", async () => {
    const team = await createFolder(database.pool, dani.id, "Produto", { joinCreator: true });
    await addFolderMemberByEmail(database.pool, team, { id: dani.id, email: "admin@exemplo.com" }, lia.email);
    const teamMeeting = await createMeeting(database.pool, { ownerId: dani.id, title: "Metas", source: "captions" });
    await setMeetingSharing(database.pool, teamMeeting, { visibility: "folder", folderId: team, shareTranscript: false });
    const folder = await createPersonalFolder(database.pool, lia.id, "Metas do ciclo");
    await addMeetingToPersonalFolder(database.pool, folder.id, teamMeeting, viewerOf(lia));
    expect(await folderMeetingIds(lia, folder.id)).toEqual([teamMeeting]);

    await removeFolderMember(database.pool, team, { id: lia.id, email: lia.email }, lia.id);
    expect(await folderMeetingIds(lia, folder.id)).toEqual([]);
    expect(await countOf(lia, folder.id)).toBe(0);

    await addFolderMemberByEmail(database.pool, team, { id: dani.id, email: "admin@exemplo.com" }, lia.email);
    expect(await folderMeetingIds(lia, folder.id)).toEqual([teamMeeting]);

    await moveMeetingToTrash(database.pool, teamMeeting);
    expect(await folderMeetingIds(lia, folder.id)).toEqual([]);
  });

  it("puts the folders used last first in the note picker and marks the ones holding the meeting", async () => {
    const meeting = await createMeeting(database.pool, { ownerId: caio.id, title: "Escolha", source: "captions" });
    const older = await createPersonalFolder(database.pool, caio.id, "Antiga");
    const newer = await createPersonalFolder(database.pool, caio.id, "Nova");
    await addMeetingToPersonalFolder(database.pool, older.id, meeting, viewerOf(caio));
    const choices = await listPersonalFolderChoices(database.pool, viewerOf(caio), meeting);
    expect(choices[0]).toMatchObject({ id: older.id, holdsMeeting: true, meetingCount: 1 });
    expect(choices.find((choice) => choice.id === newer.id)?.holdsMeeting).toBe(false);

    await removeMeetingFromPersonalFolder(database.pool, older.id, meeting, caio.id);
    expect((await listPersonalFolderChoices(database.pool, viewerOf(caio), meeting)).every((choice) => !choice.holdsMeeting)).toBe(true);
    await expect(removeMeetingFromPersonalFolder(database.pool, older.id, meeting, lia.id)).rejects.toMatchObject({ status: 404 });
  });

  it("deletes a folder without touching its meetings", async () => {
    const folder = await createPersonalFolder(database.pool, dani.id, "Temporária");
    const meeting = await createMeeting(database.pool, { ownerId: dani.id, title: "Fica", source: "captions" });
    await addMeetingToPersonalFolder(database.pool, folder.id, meeting, viewerOf(dani));
    await expect(deletePersonalFolder(database.pool, folder.id, lia.id)).rejects.toMatchObject({ status: 404 });
    await deletePersonalFolder(database.pool, folder.id, dani.id);
    expect((await listPersonalFolders(database.pool, viewerOf(dani))).some((item) => item.id === folder.id)).toBe(false);
    const mine = await listMeetingsForViewer(database.pool, viewerOf(dani), { kind: "mine" });
    expect(mine.some((item) => item.id === meeting)).toBe(true);
  });

  it("tells a team id apart from a personal folder id", async () => {
    const team = await createFolder(database.pool, lia.id, "Engenharia", { joinCreator: false });
    const folder = await createPersonalFolder(database.pool, lia.id, "Engenharia");
    expect(await teamFolderExists(database.pool, team)).toBe(true);
    expect(await teamFolderExists(database.pool, folder.id)).toBe(false);
  });

  describe("routes", () => {
    const request = (method: string, path: string, email: string | null, body?: unknown, extra: Record<string, string> = {}) => {
      const headers: Record<string, string> = { "content-type": "application/json", ...extra };
      if (email) headers["x-auth-request-email"] = email;
      return new Request(`http://aveia.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    };

    it("creates a folder holding the meeting in one call, and reuses it on the second", async () => {
      const { POST } = await import("@/app/api/personal-folders/route");
      const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Entrevista", source: "captions" });
      const context = { params: Promise.resolve({}) };
      expect((await POST(request("POST", "/api/personal-folders", null, { name: "Entrevistas" }), context)).status).toBe(401);
      expect((await POST(request("POST", "/api/personal-folders", lia.email, { name: "Entrevistas" }, { "sec-fetch-site": "cross-site" }), context)).status).toBe(403);
      const created = await POST(request("POST", "/api/personal-folders", lia.email, { name: "Entrevistas", meetingId: meeting }), context);
      expect(created.status).toBe(201);
      const { id } = (await created.json()) as { id: string };
      expect(await folderMeetingIds(lia, id)).toEqual([meeting]);
      const reused = await POST(request("POST", "/api/personal-folders", lia.email, { name: "entrevistas" }), context);
      expect(reused.status).toBe(200);
      expect(((await reused.json()) as { id: string }).id).toBe(id);
    });

    it("lists the folders with a mark on the ones that hold the meeting", async () => {
      const { GET } = await import("@/app/api/personal-folders/route");
      const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Escolha de pastas", source: "captions" });
      const holding = await createPersonalFolder(database.pool, lia.id, "Com a reunião");
      await createPersonalFolder(database.pool, lia.id, "Sem a reunião");
      await addMeetingToPersonalFolder(database.pool, holding.id, meeting, viewerOf(lia));
      const context = { params: Promise.resolve({}) };
      expect((await GET(request("GET", `/api/personal-folders?meetingId=${meeting}`, null), context)).status).toBe(401);
      expect((await GET(request("GET", "/api/personal-folders?meetingId=nada", lia.email), context)).status).toBe(404);
      const response = await GET(request("GET", `/api/personal-folders?meetingId=${meeting}`, lia.email), context);
      expect(response.status).toBe(200);
      const { folders } = (await response.json()) as { folders: { name: string; holdsMeeting: boolean }[] };
      expect(folders.find((folder) => folder.name === "Com a reunião")?.holdsMeeting).toBe(true);
      expect(folders.find((folder) => folder.name === "Sem a reunião")?.holdsMeeting).toBe(false);
    });

    it("does not create the folder when the meeting cannot be opened", async () => {
      const { POST } = await import("@/app/api/personal-folders/route");
      const hidden = await createMeeting(database.pool, { ownerId: caio.id, title: "Fechada", source: "captions" });
      const response = await POST(request("POST", "/api/personal-folders", lia.email, { name: "Não pode", meetingId: hidden }), { params: Promise.resolve({}) });
      expect(response.status).toBe(404);
      expect((await listPersonalFolders(database.pool, viewerOf(lia))).some((folder) => folder.name === "Não pode")).toBe(false);
    });

    it("adds and removes a meeting, and renames and deletes only the owner's folder", async () => {
      const folder = await createPersonalFolder(database.pool, lia.id, "Rotas");
      const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Rotas", source: "captions" });
      const add = await import("@/app/api/personal-folders/[id]/meetings/route");
      const remove = await import("@/app/api/personal-folders/[id]/meetings/[meetingId]/route");
      const single = await import("@/app/api/personal-folders/[id]/route");

      const added = await add.POST(request("POST", `/api/personal-folders/${folder.id}/meetings`, lia.email, { meetingId: meeting }), {
        params: Promise.resolve({ id: folder.id }),
      });
      expect(added.status).toBe(200);
      expect(await folderMeetingIds(lia, folder.id)).toEqual([meeting]);

      const removed = await remove.DELETE(request("DELETE", `/api/personal-folders/${folder.id}/meetings/${meeting}`, lia.email), {
        params: Promise.resolve({ id: folder.id, meetingId: meeting }),
      });
      expect(removed.status).toBe(200);
      expect(await folderMeetingIds(lia, folder.id)).toEqual([]);

      const params = { params: Promise.resolve({ id: folder.id }) };
      expect((await single.PATCH(request("PATCH", `/api/personal-folders/${folder.id}`, caio.email, { name: "Dela" }), params)).status).toBe(404);
      expect((await single.PATCH(request("PATCH", `/api/personal-folders/${folder.id}`, lia.email, { name: "Rotas novas" }), params)).status).toBe(200);
      expect((await single.DELETE(request("DELETE", `/api/personal-folders/${folder.id}`, caio.email), params)).status).toBe(404);
      expect((await single.DELETE(request("DELETE", `/api/personal-folders/${folder.id}`, lia.email), params)).status).toBe(200);
    });
  });
});
