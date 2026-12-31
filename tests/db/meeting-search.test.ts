import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { searchMeetingsForViewer } from "@/lib/meeting-search";
import { createMeeting, endMeeting, saveGeneratedNotes, saveMyNotes, setMeetingSharing, upsertCaptionLines } from "@/lib/meetings";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };

const HOUR = 60 * 60 * 1000;
const BASE_TIME = Math.floor(Date.now() / HOUR) * HOUR - 72 * HOUR;

describe.skipIf(!hasTestDatabase)("meeting search", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let titleId: string;
  let sectionId: string;
  let transcriptId: string;
  let bothId: string;
  let privateNotesId: string;
  let closedTranscriptId: string;
  const previousEnv = { ...process.env };

  const viewerOf = (person: Person) => ({ id: person.id, email: person.email });

  const make = async (owner: Person, input: { title: string; hoursAfter: number; speech?: string; section?: string; myNotes?: string }) => {
    const startedAt = new Date(BASE_TIME + input.hoursAfter * HOUR);
    const id = await createMeeting(database.pool, { ownerId: owner.id, title: input.title, source: "captions", now: startedAt });
    if (input.speech) {
      await upsertCaptionLines(database.pool, id, [{ key: `line-${id}`, speaker: "Caio", text: input.speech, seenAt: startedAt.getTime() + 1000 }]);
    }
    if (input.myNotes) await saveMyNotes(database.pool, id, input.myNotes);
    await endMeeting(database.pool, id, "stopped", new Date(startedAt.getTime() + 30 * 60 * 1000));
    await saveGeneratedNotes(
      database.pool,
      id,
      { summary: "resumo da reunião", sections: [{ title: "Decisões", items: [{ text: input.section ?? "nada decidido", mine: true }] }], templateName: "Reunião de time", model: "fake" },
      null,
    );
    return id;
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin.aveia@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    const admin = await insertUser(database.pool, "admin.aveia@exemplo.com", "Admin");
    const teamId = await createFolder(database.pool, caio.id, "Produto");
    await addFolderMemberByEmail(database.pool, teamId, admin, lia.email);
    titleId = await make(lia, { title: "Piloto de leitura com as escolas", hoursAfter: 0 });
    sectionId = await make(lia, { title: "Planejamento do trimestre", hoursAfter: 1, section: "Meta por turma entra primeiro, com piloto em 5 escolas." });
    transcriptId = await make(lia, { title: "Retro da sprint", hoursAfter: 2, speech: "o piloto atrasou porque a lista chegou tarde" });
    bothId = await make(lia, { title: "Kickoff do piloto", hoursAfter: 3, section: "fechar o piloto em novembro" });
    privateNotesId = await make(caio, { title: "Revisão da estante", hoursAfter: 4, myNotes: "rascunho sobre o piloto" });
    closedTranscriptId = await make(caio, { title: "1:1 Caio e Dani", hoursAfter: 5, speech: "o piloto da escola nova" });
    await setMeetingSharing(database.pool, privateNotesId, { visibility: "folder", folderId: teamId, shareTranscript: true });
    await setMeetingSharing(database.pool, closedTranscriptId, { visibility: "folder", folderId: teamId, shareTranscript: false });
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("groups meetings by where the words were found, title first", async () => {
    const search = await searchMeetingsForViewer(database.pool, viewerOf(lia), "  piloto ");
    expect(search.query).toBe("piloto");
    expect(search.total).toBe(4);
    expect(search.groups.map((group) => [group.match, group.label, group.results.map((result) => result.item.id)])).toEqual([
      ["title", "No título", [bothId, titleId]],
      ["notes", "Nas notas", [sectionId]],
      ["transcript", "Nas transcrições", [transcriptId]],
    ]);
  });

  it("brings the snippet and the speaker of the match", async () => {
    const search = await searchMeetingsForViewer(database.pool, viewerOf(lia), "piloto");
    const byMatch = Object.fromEntries(search.groups.map((group) => [group.match, group.results[0]]));
    expect(byMatch.title).toMatchObject({ snippet: "", speaker: "" });
    expect(byMatch.notes).toMatchObject({ snippet: "Meta por turma entra primeiro, com piloto em 5 escolas.", speaker: "" });
    expect(byMatch.transcript).toMatchObject({ snippet: "o piloto atrasou porque a lista chegou tarde", speaker: "Caio" });
  });

  it("never finds the owner's own notes or a closed transcript for someone else", async () => {
    const search = await searchMeetingsForViewer(database.pool, viewerOf(lia), "piloto");
    const ids = search.groups.flatMap((group) => group.results.map((result) => result.item.id));
    expect(ids).not.toContain(privateNotesId);
    expect(ids).not.toContain(closedTranscriptId);
    expect(JSON.stringify(search)).not.toContain("rascunho");
    expect(JSON.stringify(search)).not.toContain("escola nova");
  });

  it("lets the owner find their own notes and transcript", async () => {
    const search = await searchMeetingsForViewer(database.pool, viewerOf(caio), "piloto");
    expect(search.groups.map((group) => [group.match, group.results.map((result) => result.item.id)])).toEqual([
      ["notes", [privateNotesId]],
      ["transcript", [closedTranscriptId]],
    ]);
  });

  it("caps each group but counts every match", async () => {
    const search = await searchMeetingsForViewer(database.pool, viewerOf(lia), "piloto", 1);
    expect(search.total).toBe(4);
    expect(search.groups.map((group) => group.results.length)).toEqual([1, 1, 1]);
  });

  it("returns nothing for an empty query", async () => {
    expect(await searchMeetingsForViewer(database.pool, viewerOf(lia), "   ")).toEqual({ query: "", total: 0, limited: false, groups: [] });
  });

  it("says when more meetings match than the search returns", async () => {
    const rui = await insertUser(database.pool, "rui.campos@exemplo.com", "Rui Campos");
    for (let index = 0; index < 201; index += 1) await make(rui, { title: `Lote de devolutivas ${index}`, hoursAfter: 10 + index });
    const search = await searchMeetingsForViewer(database.pool, viewerOf(rui), "devolutivas", 3);
    expect(search.total).toBe(200);
    expect(search.limited).toBe(true);
    expect((await searchMeetingsForViewer(database.pool, viewerOf(lia), "piloto")).limited).toBe(false);
  });

  it("treats like wildcards as plain text", async () => {
    expect((await searchMeetingsForViewer(database.pool, viewerOf(lia), "%")).total).toBe(0);
  });
});
