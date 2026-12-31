import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMeeting, endMeeting, listTranscriptLines, upsertCaptionLines } from "@/lib/meetings";
import { nameSpeakersFromMeet } from "@/lib/notes/caption-names";
import { sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const START = new Date(Date.UTC(2026, 9, 28, 15, 0, 0));
const at = (seconds: number) => START.getTime() + seconds * 1000;

describe.skipIf(!hasTestDatabase)("legenda do Meet dá nome às vozes do app", () => {
  let database: TestDatabase;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
  });

  afterAll(async () => {
    await database?.drop();
  });

  const addTab = async (meetingId: string, key: string, speaker: string, seconds: number, text: string) => {
    await database.pool.query(
      "INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, $2, to_timestamp($3::double precision / 1000), 'tab', $4, $5)",
      [meetingId, key, at(seconds), speaker, text],
    );
    await sealWrittenRows(database.pool, { meetingId });
  };

  it("usa só a legenda do mesmo dono e do mesmo horário", async () => {
    const lia = await insertUser(database.pool, "lia@aveia.test", "Lia Moreira");
    const caio = await insertUser(database.pool, "caio@aveia.test", "Caio Lima");
    const app = await createMeeting(database.pool, { ownerId: lia.id, title: "Retro", source: "app", now: START });
    const captions = await createMeeting(database.pool, { ownerId: lia.id, title: "Retro", source: "captions", extRoomId: "tab:7", now: new Date(at(-20)) });
    const stranger = await createMeeting(database.pool, { ownerId: caio.id, title: "Retro", source: "captions", extRoomId: "tab:9", now: START });
    await upsertCaptionLines(database.pool, captions, [
      { key: "s-1", speaker: "Falcone", text: "Ontem eu encontrei um baralho antigo na minha gaveta", seenAt: at(1) },
      { key: "s-2", speaker: "Nadia Kessler", text: "eu levaria uma lanterna de cabeça pra trilha", seenAt: at(10) },
      { key: "s-3", speaker: "Você", text: "concordo com vocês", seenAt: at(18) },
    ]);
    await upsertCaptionLines(database.pool, stranger, [{ key: "x-1", speaker: "Outra Pessoa", text: "Ontem eu encontrei um baralho antigo na minha gaveta", seenAt: at(1) }]);
    await addTab(app, "tab-pessoas-00001", "Pessoa 1", 0.5, "Ontem, eu encontrei um baralho antigo na minha gaveta");
    await addTab(app, "tab-pessoas-00002", "Pessoa 2", 9.5, "Eu levaria uma lanterna de cabeça pra trilha");
    await addTab(app, "tab-pessoas-00003", "Pessoa 3", 18, "Concordo com vocês");
    await endMeeting(database.pool, app, "stopped", new Date(at(30)));

    const naming = await nameSpeakersFromMeet(database.pool, app);
    expect([...naming.byLabel].sort()).toEqual([
      ["Pessoa 1", "Falcone"],
      ["Pessoa 2", "Nadia Kessler"],
    ]);
    const speakers = (await listTranscriptLines(database.pool, app)).map((line) => line.speaker);
    expect(speakers).toEqual(["Falcone", "Nadia Kessler", "Pessoa 3"]);
    const untouched = (await listTranscriptLines(database.pool, captions)).map((line) => line.speaker);
    expect(untouched).toEqual(["Falcone", "Nadia Kessler", "Você"]);
  });

  it("não mexe numa reunião de legenda nem numa sem legenda no horário", async () => {
    const bia = await insertUser(database.pool, "bia@aveia.test", "Bia Souza");
    const captions = await createMeeting(database.pool, { ownerId: bia.id, title: "Daily", source: "captions", extRoomId: "tab:3", now: START });
    expect((await nameSpeakersFromMeet(database.pool, captions)).byLabel.size).toBe(0);
    const later = await createMeeting(database.pool, { ownerId: bia.id, title: "Daily", source: "app", now: new Date(at(7200)) });
    await upsertCaptionLines(database.pool, captions, [{ key: "b-1", speaker: "Falcone", text: "bom dia time", seenAt: at(1) }]);
    await addTab(later, "tab-pessoas-00001", "Pessoa 1", 7201, "bom dia time");
    expect((await nameSpeakersFromMeet(database.pool, later)).byLabel.size).toBe(0);
  });
});
