import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { buildAgendaBriefs } from "@/lib/brief";
import type { AgendaItem } from "@/lib/calendar/agenda-items";
import { addFolderMemberByEmail, createFolder } from "@/lib/folders";
import { createMeeting, endMeeting, moveMeetingToTrash, saveGeneratedNotes, setMeetingSharing, upsertCaptionLines } from "@/lib/meetings";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

process.env.ALLOWED_DOMAINS = "exemplo.com";
process.env.AVEIA_ADMIN_EMAILS = "caio.tavares@exemplo.com";

describe.skipIf(!hasTestDatabase)("brief da agenda só usa reunião que a pessoa pode ler", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  let dani: { id: string; email: string; name: string };
  let teamId: string;

  const item = (id: string, title: string): AgendaItem => ({
    id,
    title,
    startsAt: new Date(Date.now() + 60 * 60_000).toISOString(),
    endsAt: new Date(Date.now() + 120 * 60_000).toISOString(),
    joinUrl: "https://meet.google.com/abc-defg-hij",
    joinKind: "meet",
    others: 1,
    attendees: [{ name: "Marina Fonseca", email: "marina@fora.com" }],
    moment: "later",
  });

  const recorded = async (ownerId: string, title: string, summary: string, speaker: string, daysAgo: number) => {
    const id = await createMeeting(database.pool, { ownerId, title, source: "captions" });
    await upsertCaptionLines(database.pool, id, [{ key: "a", speaker, text: "oi", seenAt: Date.now() }]);
    await endMeeting(database.pool, id, "stopped");
    await saveGeneratedNotes(database.pool, id, { summary, sections: [], templateName: "Reunião de time", model: "fake" }, null);
    await database.pool.query("UPDATE meetings SET state = 'ready', started_at = now() - make_interval(days => $2) WHERE id = $1", [id, daysAgo]);
    return id;
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    dani = await insertUser(database.pool, "dani.prado@exemplo.com", "Dani Prado");
    teamId = await createFolder(database.pool, caio.id, "Vendas");
    await addFolderMemberByEmail(database.pool, teamId, caio, lia.email);
  });

  afterAll(async () => {
    await database.drop();
  });

  it("reunião privada de outra pessoa nunca aparece", async () => {
    await recorded(dani.id, "Proposta", "segredo da Dani", "Marina Fonseca", 1);
    const briefs = await buildAgendaBriefs(database.pool, { id: lia.id, email: lia.email }, [item("e1", "Proposta")]);
    expect(briefs.e1).toEqual({ people: ["Marina Fonseca"], last: null });
  });

  it("só as notas: a fala não serve para casar nem revela quem falou, o título serve", async () => {
    const notesOnly = await recorded(caio.id, "Renovação", "resumo da renovação", "Marina Fonseca", 2);
    await setMeetingSharing(database.pool, notesOnly, { visibility: "folder", folderId: teamId, shareTranscript: false });
    const bySpeaker = await buildAgendaBriefs(database.pool, { id: lia.id, email: lia.email }, [item("e2", "Assunto novo")]);
    expect(bySpeaker.e2!.last).toBeNull();
    const byTitle = await buildAgendaBriefs(database.pool, { id: lia.id, email: lia.email }, [item("e3", "Renovação")]);
    expect(byTitle.e3!.last).toMatchObject({ id: notesOnly, summary: "resumo da renovação", people: [] });
  });

  it("com transcrição compartilhada a fala casa e o nome aparece; lixeira some", async () => {
    const shared = await recorded(caio.id, "Kickoff", "resumo do kickoff", "Marina Fonseca", 3);
    await setMeetingSharing(database.pool, shared, { visibility: "folder", folderId: teamId, shareTranscript: true });
    const found = await buildAgendaBriefs(database.pool, { id: lia.id, email: lia.email }, [item("e4", "Assunto novo")]);
    expect(found.e4!.last).toMatchObject({ id: shared, people: ["Marina Fonseca"], summary: "resumo do kickoff" });
    await moveMeetingToTrash(database.pool, shared);
    const gone = await buildAgendaBriefs(database.pool, { id: lia.id, email: lia.email }, [item("e5", "Assunto novo")]);
    expect(gone.e5!.last).toBeNull();
  });

  it("quem sai do time deixa de ver no brief", async () => {
    const mine = await recorded(caio.id, "Retro", "resumo da retro", "Marina Fonseca", 4);
    await setMeetingSharing(database.pool, mine, { visibility: "folder", folderId: teamId, shareTranscript: true });
    expect((await buildAgendaBriefs(database.pool, { id: lia.id, email: lia.email }, [item("e6", "Retro")])).e6!.last?.id).toBe(mine);
    await database.pool.query("UPDATE folder_members SET removed_at = now() WHERE folder_id = $1 AND user_id = $2", [teamId, lia.id]);
    expect((await buildAgendaBriefs(database.pool, { id: lia.id, email: lia.email }, [item("e7", "Retro")])).e7!.last).toBeNull();
  });
});
