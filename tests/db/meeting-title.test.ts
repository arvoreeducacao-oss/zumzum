import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMeeting, endMeeting, upsertCaptionLines } from "@/lib/meetings";
import { generateNotesForMeeting, type NotesModel } from "@/lib/notes/generate";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const answer = {
  title: "Piloto de leitura na rede",
  summary: "O time combinou o piloto.",
  sections: [{ title: "Decisões", items: [{ text: "Começar o piloto em março.", fromMyNotes: false }] }],
  tasks: [],
};

const fake: NotesModel = {
  id: "fake-model",
  async generate() {
    return answer;
  },
};

describe.skipIf(!hasTestDatabase)("título automático no banco", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
  });

  afterAll(async () => {
    await database.drop();
  });

  async function recorded(title: string): Promise<string> {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title, source: "app" });
    await upsertCaptionLines(database.pool, id, [{ key: "a", speaker: "Caio Tavares", text: "vamos de piloto em março", seenAt: Date.now() }]);
    await endMeeting(database.pool, id, "stopped");
    return id;
  }

  async function titleOf(id: string): Promise<string> {
    const result = await queryMeeting<{ title: string }>(database.pool, "SELECT title FROM meetings WHERE id = $1", [id]);
    return result.rows[0]!.title;
  }

  it("a reunião fora da agenda ganha o título que a IA sugeriu", async () => {
    for (const title of ["Reunião no computador", "Reunião no Zoom", "Reunião"]) {
      const id = await recorded(title);
      expect((await generateNotesForMeeting(database.pool, id, { model: fake })).ok).toBe(true);
      expect(await titleOf(id)).toBe("Piloto de leitura na rede");
    }
  });

  it("o título da agenda ou dado pela pessoa fica como está", async () => {
    for (const title of ["Daily", "Reunião no MEC"]) {
      const id = await recorded(title);
      expect((await generateNotesForMeeting(database.pool, id, { model: fake })).ok).toBe(true);
      expect(await titleOf(id)).toBe(title);
    }
  });

  it("gerar a nota de novo não troca o título já dado", async () => {
    const id = await recorded("Reunião no computador");
    await generateNotesForMeeting(database.pool, id, { model: fake });
    const other: NotesModel = { id: "fake-model", async generate() { return { ...answer, title: "Outro assunto" }; } };
    await generateNotesForMeeting(database.pool, id, { model: other });
    expect(await titleOf(id)).toBe("Piloto de leitura na rede");
  });

  it("a sugestão não fica guardada dentro da nota", async () => {
    const id = await recorded("Reunião no computador");
    await generateNotesForMeeting(database.pool, id, { model: fake });
    const saved = await queryMeeting(database.pool, "SELECT generated FROM notes WHERE meeting_id = $1", [id]);
    expect(saved.rows[0]!.generated.suggestedTitle).toBeUndefined();
  });
});
