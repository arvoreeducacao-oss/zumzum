import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildMeetingAskContext } from "@/lib/ask";
import { requireAdmin } from "@/lib/admin";
import { addFolderMemberByEmail, archiveFolder, createFolder, listTeamsForAdmin, removeFolderMember, updateFolder } from "@/lib/folders";
import {
  countOutsideSpeakers,
  createMeeting,
  endMeeting,
  listMeetingsForViewer,
  loadSidebar,
  moveMeetingToTrash,
  readMeetingAs,
  saveGeneratedNotes,
  saveMyNotes,
  setMeetingSharing,
  upsertCaptionLines,
} from "@/lib/meetings";
import { generateNotesForMeeting, type NotesModel } from "@/lib/notes/generate";
import { createTemplate, listTemplatesForUser, pickTemplate } from "@/lib/templates";
import { openMeetingRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const DOMAINS = ["exemplo.com", "parceira.com.br"];
process.env.ALLOWED_DOMAINS = DOMAINS.join(",");
process.env.AVEIA_ADMIN_EMAILS = "lia.moreira@exemplo.com";

describe.skipIf(!hasTestDatabase)("leitura de reunião pelo banco", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  let dani: { id: string; email: string; name: string };
  let folderId: string;
  let privateId: string;
  let folderMeetingId: string;
  let notesOnlyId: string;
  let linkId: string;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    dani = await insertUser(database.pool, "dani.prado@parceira.com.br", "Dani Prado");
    folderId = await createFolder(database.pool, lia.id, "Produto");
    await addFolderMemberByEmail(database.pool, folderId, lia, caio.email);

    const make = async (title: string, secret: string) => {
      const id = await createMeeting(database.pool, { ownerId: lia.id, title, source: "captions" });
      await upsertCaptionLines(database.pool, id, [
        { key: "a", speaker: "Caio Tavares", text: `palavra ${secret} dita na transcrição`, seenAt: 1_760_000_000_000 },
        { key: "b", speaker: "Marina de Fora", text: "sou convidada", seenAt: 1_760_000_001_000 },
        { key: "c", speaker: "Você", text: "certo", seenAt: 1_760_000_002_000 },
      ]);
      await saveMyNotes(database.pool, id, `rascunho ${secret}cru`);
      await endMeeting(database.pool, id, "stopped");
      await saveGeneratedNotes(
        database.pool,
        id,
        { summary: `resumo de ${title}`, sections: [{ title: "Decisões", items: [{ text: "seguir com o piloto", mine: true }] }], templateName: "Reunião de time", model: "fake" },
        null,
      );
      await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [id]);
      return id;
    };
    privateId = await make("Privada", "abacaxi");
    folderMeetingId = await make("Da pasta", "banana");
    notesOnlyId = await make("Só notas", "caju");
    linkId = await make("Por link", "damasco");
    await setMeetingSharing(database.pool, folderMeetingId, { visibility: "folder", folderId, shareTranscript: true });
    await setMeetingSharing(database.pool, notesOnlyId, { visibility: "folder", folderId, shareTranscript: false });
    await setMeetingSharing(database.pool, linkId, { visibility: "link", folderId: null, shareTranscript: false });
  });

  const createFolderAsAdmin = async (actor: { id: string; email: string }, name: string) => {
    requireAdmin(actor);
    return createFolder(database.pool, actor.id, name, { joinCreator: false });
  };

  afterAll(async () => {
    await database.drop();
  });

  it("readMeetingAs devolve nulo para quem não pode ler", async () => {
    expect(await readMeetingAs(database.pool, privateId, caio, DOMAINS)).toBeNull();
    expect(await readMeetingAs(database.pool, privateId, null, DOMAINS)).toBeNull();
    expect(await readMeetingAs(database.pool, folderMeetingId, dani, DOMAINS)).toBeNull();
    expect(await readMeetingAs(database.pool, "naoexiste99", lia, DOMAINS)).toBeNull();
    expect(await readMeetingAs(database.pool, linkId, { id: dani.id, email: "dani@gmail.com" }, DOMAINS)).toBeNull();
  });

  it("readMeetingAs dá o papel certo a cada pessoa", async () => {
    expect((await readMeetingAs(database.pool, privateId, lia, DOMAINS))?.access.role).toBe("owner");
    expect((await readMeetingAs(database.pool, folderMeetingId, caio, DOMAINS))?.access).toMatchObject({ role: "folder", canReadTranscript: true });
    expect((await readMeetingAs(database.pool, notesOnlyId, caio, DOMAINS))?.access).toMatchObject({ role: "folder", canReadTranscript: false });
    expect((await readMeetingAs(database.pool, linkId, dani, DOMAINS))?.access).toMatchObject({ role: "link", canReadTranscript: false });
  });

  it("a lista só traz o que readMeetingAs deixaria abrir, e link não aparece em lista", async () => {
    for (const viewer of [lia, caio, dani]) {
      const listed = await listMeetingsForViewer(database.pool, viewer, { kind: "all" });
      for (const item of listed) {
        expect(await readMeetingAs(database.pool, item.id, viewer, DOMAINS), `${viewer.name} ${item.title}`).not.toBeNull();
      }
    }
    const caioSees = (await listMeetingsForViewer(database.pool, caio, { kind: "all" })).map((item) => item.title).sort();
    expect(caioSees).toEqual(["Da pasta", "Só notas"]);
    expect(await listMeetingsForViewer(database.pool, dani, { kind: "all" })).toEqual([]);
    expect((await listMeetingsForViewer(database.pool, caio, { kind: "shared" })).length).toBe(2);
    expect(await listMeetingsForViewer(database.pool, caio, { kind: "mine" })).toEqual([]);
  });

  it("a busca não vaza transcrição escondida nem anotação crua de outra pessoa", async () => {
    const titles = async (viewer: typeof lia, term: string) =>
      (await listMeetingsForViewer(database.pool, viewer, { kind: "all" }, term)).map((item) => item.title);
    expect(await titles(lia, "caju")).toEqual(["Só notas"]);
    expect(await titles(caio, "banana")).toEqual(["Da pasta"]);
    expect(await titles(caio, "caju")).toEqual([]);
    expect(await titles(caio, "bananacru")).toEqual([]);
    expect(await titles(lia, "bananacru")).toEqual(["Da pasta"]);
    expect(await titles(caio, "abacaxi")).toEqual([]);
    expect((await titles(caio, "piloto")).sort()).toEqual(["Da pasta", "Só notas"]);
    expect(await titles(caio, "%")).toEqual([]);
  });

  it("perguntar sobre a reunião usa só o que a pessoa pode ler", async () => {
    const asOwner = await readMeetingAs(database.pool, notesOnlyId, lia, DOMAINS);
    const ownerContext = await buildMeetingAskContext(database.pool, asOwner!.meeting, asOwner!.access);
    expect(ownerContext).toContain("palavra caju dita");
    expect(ownerContext).toContain("rascunho cajucru");
    const asMember = await readMeetingAs(database.pool, notesOnlyId, caio, DOMAINS);
    const memberContext = await buildMeetingAskContext(database.pool, asMember!.meeting, asMember!.access);
    expect(memberContext).toContain("seguir com o piloto");
    expect(memberContext).not.toContain("caju");
    const withTranscript = await readMeetingAs(database.pool, folderMeetingId, caio, DOMAINS);
    const sharedContext = await buildMeetingAskContext(database.pool, withTranscript!.meeting, withTranscript!.access);
    expect(sharedContext).toContain("palavra banana dita");
    expect(sharedContext).not.toContain("bananacru");
  });

  it("conta quem falou e não é usuário, sem contar a própria pessoa", async () => {
    expect(await countOutsideSpeakers(database.pool, folderMeetingId)).toBe(1);
  });

  it("sair da pasta fecha o acesso na hora", async () => {
    const temporary = await insertUser(database.pool, "rafa.lima@exemplo.com", "Rafa Lima");
    await addFolderMemberByEmail(database.pool, folderId, lia, temporary.email);
    expect(await readMeetingAs(database.pool, folderMeetingId, temporary, DOMAINS)).not.toBeNull();
    await removeFolderMember(database.pool, folderId, lia, temporary.id);
    expect(await readMeetingAs(database.pool, folderMeetingId, temporary, DOMAINS)).toBeNull();
    expect(await listMeetingsForViewer(database.pool, temporary, { kind: "all" })).toEqual([]);
    const kept = await database.pool.query("SELECT removed_at FROM folder_members WHERE folder_id = $1 AND user_id = $2", [folderId, temporary.id]);
    expect(kept.rows[0].removed_at).not.toBeNull();
  });

  it("quem não é da pasta não consegue se colocar nela, e e-mail de fora não entra", async () => {
    await expect(addFolderMemberByEmail(database.pool, folderId, dani, dani.email)).rejects.toThrow(/administra o ZumZum/);
    await expect(addFolderMemberByEmail(database.pool, folderId, lia, "alguem@gmail.com")).rejects.toThrow(/e-mail de/);
  });

  it("time público: toda a empresa lê, só admin cria e mexe nas pessoas", async () => {
    await expect(createFolderAsAdmin(caio, "Vendas")).rejects.toThrow(/administra o ZumZum/);
    const sales = await createFolderAsAdmin(lia, "Vendas");
    await addFolderMemberByEmail(database.pool, sales, lia, lia.email);
    const meeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Pipeline", source: "captions" });
    await endMeeting(database.pool, meeting, "stopped");
    await setMeetingSharing(database.pool, meeting, { visibility: "folder", folderId: sales, shareTranscript: false });
    expect(await readMeetingAs(database.pool, meeting, caio, DOMAINS)).toBeNull();
    expect((await loadSidebar(database.pool, caio)).folders.some((folder) => folder.id === sales)).toBe(false);

    await expect(updateFolder(database.pool, sales, caio, { isPublic: true })).rejects.toThrow(/administra o ZumZum/);
    await updateFolder(database.pool, sales, lia, { isPublic: true });
    expect((await readMeetingAs(database.pool, meeting, caio, DOMAINS))?.access).toMatchObject({ role: "folder", canReadTranscript: false });
    expect((await listMeetingsForViewer(database.pool, caio, { kind: "folder", folderId: sales })).map((item) => item.id)).toEqual([meeting]);
    const publicEntry = (await loadSidebar(database.pool, caio)).folders.find((folder) => folder.id === sales);
    expect(publicEntry).toMatchObject({ isPublic: true, isMember: false });
    expect(await readMeetingAs(database.pool, meeting, { id: dani.id, email: "dani@gmail.com" }, DOMAINS)).toBeNull();

    await expect(removeFolderMember(database.pool, sales, caio, lia.id)).rejects.toThrow(/administra o ZumZum/);
    await archiveFolder(database.pool, sales, lia);
    expect(await readMeetingAs(database.pool, meeting, caio, DOMAINS)).toBeNull();
    expect((await listTeamsForAdmin(database.pool, lia)).some((team) => team.id === sales)).toBe(false);
  });

  it("admin lê as reuniões de qualquer time, mas não as privadas de ninguém", async () => {
    const bia = await insertUser(database.pool, "bia.ramos@exemplo.com", "Bia Ramos");
    const team = await createFolderAsAdmin(lia, "Diretoria");
    await addFolderMemberByEmail(database.pool, team, lia, bia.email);
    const shared = await createMeeting(database.pool, { ownerId: bia.id, title: "Board", source: "captions" });
    await endMeeting(database.pool, shared, "stopped");
    await setMeetingSharing(database.pool, shared, { visibility: "folder", folderId: team, shareTranscript: false });
    const mine = await createMeeting(database.pool, { ownerId: bia.id, title: "Só da Bia", source: "captions" });
    await endMeeting(database.pool, mine, "stopped");
    await removeFolderMember(database.pool, team, lia, lia.id);

    expect((await readMeetingAs(database.pool, shared, lia, DOMAINS))?.access).toMatchObject({ role: "folder", canReadTranscript: false, canEdit: false });
    expect(await readMeetingAs(database.pool, mine, lia, DOMAINS)).toBeNull();
    expect((await listMeetingsForViewer(database.pool, lia, { kind: "folder", folderId: team })).map((item) => item.id)).toEqual([shared]);
    expect((await loadSidebar(database.pool, lia)).folders.find((folder) => folder.id === team)).toMatchObject({ isMember: false });
    expect(await readMeetingAs(database.pool, shared, dani, DOMAINS)).toBeNull();
  });

  it("quem está no time pode sair sozinho", async () => {
    const team = await createFolderAsAdmin(lia, "Suporte");
    await addFolderMemberByEmail(database.pool, team, lia, caio.email);
    await removeFolderMember(database.pool, team, caio, caio.id);
    expect((await listTeamsForAdmin(database.pool, lia)).find((entry) => entry.id === team)?.members).toEqual([]);
  });

  it("ao terminar vai para a pasta escolhida, mas só se a pessoa ainda estiver nela", async () => {
    const shared = await createMeeting(database.pool, { ownerId: lia.id, title: "Vai pra pasta", source: "captions", onEndFolderId: folderId });
    expect((await readMeetingAs(database.pool, shared, lia, DOMAINS))?.meeting.visibility).toBe("private");
    expect(await readMeetingAs(database.pool, shared, caio, DOMAINS)).toBeNull();
    await endMeeting(database.pool, shared, "stopped");
    expect((await readMeetingAs(database.pool, shared, caio, DOMAINS))?.access.role).toBe("folder");

    const otherFolder = await createFolder(database.pool, caio.id, "Engenharia");
    const leaked = await createMeeting(database.pool, { ownerId: lia.id, title: "Não vai", source: "captions", onEndFolderId: otherFolder });
    await endMeeting(database.pool, leaked, "stopped");
    expect((await readMeetingAs(database.pool, leaked, lia, DOMAINS))?.meeting.visibility).toBe("private");
    expect(await readMeetingAs(database.pool, leaked, caio, DOMAINS)).toBeNull();
  });

  it("lixeira esconde de todos menos do dono, e nada é apagado", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Vai pra lixeira", source: "captions" });
    await endMeeting(database.pool, id, "stopped");
    await setMeetingSharing(database.pool, id, { visibility: "folder", folderId, shareTranscript: true });
    expect(await readMeetingAs(database.pool, id, caio, DOMAINS)).not.toBeNull();
    await moveMeetingToTrash(database.pool, id);
    expect(await readMeetingAs(database.pool, id, caio, DOMAINS)).toBeNull();
    expect((await readMeetingAs(database.pool, id, lia, DOMAINS))?.access).toMatchObject({ inTrash: true, canEdit: false });
    expect((await listMeetingsForViewer(database.pool, lia, { kind: "all" })).some((item) => item.id === id)).toBe(false);
    expect((await listMeetingsForViewer(database.pool, lia, { kind: "trash" })).map((item) => item.id)).toEqual([id]);
    expect(await listMeetingsForViewer(database.pool, caio, { kind: "trash" })).toEqual([]);
    const row = await database.pool.query("SELECT count(*)::int AS total FROM meetings WHERE id = $1", [id]);
    expect(row.rows[0].total).toBe(1);
  });

  it("a barra lateral conta só o que a pessoa enxerga", async () => {
    const sidebar = await loadSidebar(database.pool, caio);
    expect(sidebar.mineCount).toBe(0);
    expect(sidebar.sharedCount).toBe(3);
    expect(sidebar.folders.map((folder) => [folder.name, folder.meetingCount, folder.memberCount])).toEqual([
      ["Produto", 3, 2],
      ["Engenharia", 0, 1],
    ]);
    expect((await loadSidebar(database.pool, dani)).folders).toEqual([]);
  });

  it("modelo pessoal de outra pessoa não aparece, o da pasta aparece para os membros", async () => {
    await createTemplate(database.pool, lia.id, { name: "1:1", context: "", sections: [{ title: "Como a pessoa está", instruction: "" }], titleKeywords: ["1:1"], folderId: null });
    await createTemplate(database.pool, lia.id, { name: "Devolutiva de escola", context: "", sections: [{ title: "O que ouvimos", instruction: "" }], titleKeywords: ["devolutiva"], folderId });
    const names = async (userId: string) => (await listTemplatesForUser(database.pool, userId)).map((template) => template.name).sort();
    expect(await names(lia.id)).toEqual(["1:1", "Conversa com parceiro", "Devolutiva de escola", "Entrevista", "Reunião de time"]);
    expect(await names(caio.id)).toEqual(["Conversa com parceiro", "Devolutiva de escola", "Entrevista", "Reunião de time"]);
    expect(await names(dani.id)).toEqual(["Conversa com parceiro", "Entrevista", "Reunião de time"]);
    const liaTemplates = await listTemplatesForUser(database.pool, lia.id);
    expect(pickTemplate(liaTemplates, null, "1:1 com Caio", lia.id)?.name).toBe("1:1");
    expect(pickTemplate(liaTemplates, null, "Devolutiva da escola piloto", lia.id)?.name).toBe("Devolutiva de escola");
    expect(pickTemplate(liaTemplates, null, "Entrevista com professora", lia.id)?.name).toBe("Entrevista");
    expect(pickTemplate(liaTemplates, null, "Planejamento", lia.id)?.name).toBe("Reunião de time");
    expect(pickTemplate(liaTemplates, null, "Parceria com a distribuidora", lia.id)?.name).toBe("Conversa com parceiro");
  });

  it("gera as notas com um modelo falso e, sem chave, deixa a reunião em summary-failed", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Para resumir", source: "captions" });
    await upsertCaptionLines(database.pool, id, [{ key: "a", speaker: "Caio Tavares", text: "vamos de piloto", seenAt: Date.now() }]);
    await saveMyNotes(database.pool, id, "piloto 5 escolas");
    expect(await generateNotesForMeeting(database.pool, id, { model: null })).toEqual({ ok: false, failure: "empty" });
    await endMeeting(database.pool, id, "stopped");

    expect(await generateNotesForMeeting(database.pool, id, { model: null })).toEqual({ ok: false, failure: "no-key" });
    const failed = await database.pool.query("SELECT state, summary_error FROM meetings WHERE id = $1", [id]);
    expect(failed.rows[0]).toEqual({ state: "summary-failed", summary_error: "no-key" });

    const prompts: string[] = [];
    const fake: NotesModel = {
      id: "fake-model",
      async generate({ prompt }) {
        prompts.push(prompt);
        return {
          summary: "Decidiram pelo piloto.",
          sections: [
            { title: "Decisões", items: [{ text: "Piloto em 5 escolas.", fromMyNotes: true }] },
            { title: "Próximos passos", items: [{ text: "**Caio** fecha a lista.", fromMyNotes: false }] },
          ],
        };
      },
    };
    const outcome = await generateNotesForMeeting(database.pool, id, { model: fake });
    expect(outcome.ok).toBe(true);
    expect(prompts[0]).toContain("piloto 5 escolas");
    expect(prompts[0]).toContain("Caio Tavares: vamos de piloto");
    const ready = await openMeetingRows(
      database.pool,
      id,
      (await database.pool.query("SELECT m.state, m.summary_error, n.generated FROM meetings m JOIN notes n ON n.meeting_id = m.id WHERE m.id = $1", [id])).rows,
    );
    expect(ready[0].state).toBe("ready");
    expect(ready[0].summary_error).toBeNull();
    expect(ready[0].generated.sections.map((section: { title: string }) => section.title)).toEqual(["Decisões", "Próximos passos", "Ficou em aberto"]);

    const broken: NotesModel = { id: "quebrado", generate: async () => "não sei" };
    expect(await generateNotesForMeeting(database.pool, id, { model: broken })).toEqual({ ok: false, failure: "parse-error" });
    const kept = await openMeetingRows(database.pool, id, (await database.pool.query("SELECT generated FROM notes WHERE meeting_id = $1", [id])).rows);
    expect(kept[0].generated.summary).toBe("Decidiram pelo piloto.");
  });
});
