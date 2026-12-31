import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMeeting, listSpeakers, listTranscriptLines } from "@/lib/meetings";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("mensagens do chat do Meet na transcrição", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  let liaToken = "";
  let caioToken = "";
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    liaToken = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    caioToken = (await createDeviceToken(database.pool, caio.id, "Chrome do Caio")).token;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  const send = async (token: string, body: unknown) => {
    const { POST } = await import("@/app/api/ext/chat/route");
    return POST(new Request("http://aveia.test/api/ext/chat", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }));
  };

  const chatLines = async (meetingId: string) =>
    (await listTranscriptLines(database.pool, meetingId)).filter((line) => line.source === "chat").map((line) => `${line.speaker}: ${line.text}`);

  it("sem gravação no ar nada é guardado, e o token é exigido", async () => {
    const now = Date.now();
    expect((await send("", { room: "abc-defg-hij", messages: [] })).status).toBe(401);
    const idle = await send(liaToken, { room: "abc-defg-hij", messages: [{ key: "m1", author: "Falcone", text: "oi", at: now - 1000 }] });
    expect(idle.status).toBe(200);
    expect(await idle.json()).toMatchObject({ recording: false, meetingId: null, kept: 0 });
    expect((await send(liaToken, { room: "<script>", messages: [] })).status).toBe(400);
  });

  it("com gravação no ar, cada mensagem vira uma linha da transcrição no horário dela, uma vez só", async () => {
    const started = new Date(Date.now() - 120_000);
    const at = (seconds: number) => started.getTime() + seconds * 1000;
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento", source: "app", now: started });
    await database.pool.query(
      "INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, 'tab-1', to_timestamp($2::double precision / 1000), 'tab', 'Falcone', 'vamos falar do baralho')",
      [meetingId, at(5)],
    );
    const first = await send(liaToken, {
      room: "abc-defg-hij",
      messages: [
        { key: "m1", author: "Nadia Kessler", text: "Acho que dá para fazer de outro jeito", at: at(10) },
        { key: "m2", author: "Lia Moreira", text: "Mandei o link da planilha", at: at(12) },
        { key: "m3", author: "", text: "sem autor", at: at(13) },
        { key: "m4", author: "Muito antiga", text: "antes da reunião", at: at(-600) },
        { key: "m5", author: "Falcone", text: "Oi! Estou usando o ZumZum para transcrever e tomar notas desta reunião.", at: at(14) },
        { key: "m8", author: "frame_person", text: "nome de ícone", at: at(15) },
        { key: "m9", author: "", self: true, text: "Vou compartilhar a tela", at: at(16) },
      ],
    });
    expect(await first.json()).toMatchObject({ recording: true, meetingId, kept: 3 });

    const again = await send(liaToken, {
      room: "abc-defg-hij",
      messages: [
        { key: "m1", author: "Nadia Kessler", text: "Acho que dá para fazer de outro jeito", at: at(10) },
        { key: "painel-m1", author: "Nadia Kessler", text: "Acho que dá para fazer de outro jeito", at: at(11) },
        { key: "m6", author: "Nadia Kessler", text: "E depois revisamos", at: at(20) },
        { key: "m7", author: "Nadia Kessler", text: "E depois revisamos", at: at(21) },
      ],
    });
    expect(await again.json()).toMatchObject({ kept: 1 });

    const lines = await listTranscriptLines(database.pool, meetingId);
    expect(lines.map((line) => [line.source, line.speaker])).toEqual([
      ["tab", "Falcone"],
      ["chat", "Nadia Kessler"],
      ["chat", "Lia Moreira"],
      ["chat", "Lia Moreira"],
      ["chat", "Nadia Kessler"],
    ]);
    expect(lines[1]?.key).toBe("chat-m1");
    expect(lines[1]?.at).toBe(new Date(at(10)).toISOString());

    await send(caioToken, { room: "abc-defg-hij", messages: [{ key: "c1", author: "Outra Pessoa", text: "de outra conta", at: at(30) }] });
    expect(await chatLines(meetingId)).toEqual(["Nadia Kessler: Acho que dá para fazer de outro jeito", "Lia Moreira: Mandei o link da planilha", "Lia Moreira: Vou compartilhar a tela", "Nadia Kessler: E depois revisamos"]);
    expect(await listSpeakers(database.pool, meetingId)).toContain("Falcone");
  });
});
