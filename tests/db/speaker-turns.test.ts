import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMeeting, endMeeting, listTranscriptLines } from "@/lib/meetings";
import { nameSpeakersFromMeet } from "@/lib/notes/caption-names";
import { createDeviceToken } from "@/lib/users";
import { queryUser, sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("quem fala no Meet, sem legenda", () => {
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
    const { POST } = await import("@/app/api/ext/speakers/route");
    return POST(new Request("http://aveia.test/api/ext/speakers", { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${token}` }, body: JSON.stringify(body) }));
  };

  const ownTurns = async (ownerId: string) =>
    (await queryUser<{ speaker: string }>(database.pool, "SELECT speaker FROM speaker_turns WHERE owner_id = $1 ORDER BY started_at", [ownerId])).rows.map((row) => row.speaker);

  it("sem gravação do app no ar nada é guardado, e o token é exigido", async () => {
    const now = Date.now();
    const unauthorized = await send("", { room: "abc-defg-hij", turns: [] });
    expect(unauthorized.status).toBe(401);
    const idle = await send(liaToken, { room: "abc-defg-hij", turns: [{ key: "s1-1", speaker: "Falcone", from: now - 5000, to: now - 1000 }] });
    expect(idle.status).toBe(200);
    expect(await idle.json()).toMatchObject({ recording: false, meetingId: null, kept: 0 });
    expect(await ownTurns(lia.id)).toEqual([]);
    const bad = await send(liaToken, { room: "<script>", turns: [] });
    expect(bad.status).toBe(400);
  });

  it("com o app gravando, guarda a linha do tempo de quem grava e dá nome às vozes ao parar", async () => {
    const started = new Date(Date.now() - 60_000);
    const at = (seconds: number) => started.getTime() + seconds * 1000;
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Retro", source: "app", now: started });
    const first = await send(liaToken, {
      room: "abc-defg-hij",
      turns: [
        { key: "s1-1", speaker: "Falcone", participant: "spaces/x/devices/1", from: at(1), to: at(6) },
        { key: "s1-2", speaker: "Lia Moreira", from: at(6), to: at(8) },
        { key: "s1-3", speaker: "", from: at(8), to: at(9) },
        { key: "s1-4", speaker: "Muito antiga", from: at(-7200), to: at(-7190) },
        { key: "s1-6", speaker: "frame_person", participant: "spaces/x/devices/2", from: at(2), to: at(4) },
        { key: "s1-7", speaker: "mic_off", from: at(2), to: at(4) },
      ],
    });
    expect(await first.json()).toMatchObject({ recording: true, meetingId, kept: 1 });
    await send(liaToken, { room: "abc-defg-hij", turns: [{ key: "s1-1", speaker: "Falcone", participant: "spaces/x/devices/1", from: at(1), to: at(9.5) }, { key: "s1-5", speaker: "Nadia Kessler", from: at(10), to: at(20) }] });
    expect(await ownTurns(lia.id)).toEqual(["Falcone", "Nadia Kessler"]);
    const grown = await database.pool.query<{ ended_at: Date }>("SELECT ended_at FROM speaker_turns WHERE owner_id = $1 AND turn_key = 's1-1'", [lia.id]);
    expect(grown.rows[0]?.ended_at.getTime()).toBe(at(9.5));
    const kept = await database.pool.query<{ participant_id: string }>("SELECT participant_id FROM speaker_turns WHERE owner_id = $1 AND turn_key = 's1-1'", [lia.id]);
    expect(kept.rows[0]?.participant_id).toBe("spaces/x/devices/1");
    const unnamed = await database.pool.query<{ participant_id: string }>("SELECT participant_id FROM speaker_turns WHERE owner_id = $1 AND turn_key = 's1-5'", [lia.id]);
    expect(unnamed.rows[0]?.participant_id).toBe("");

    await send(caioToken, { room: "abc-defg-hij", turns: [{ key: "c1-1", speaker: "Outra Pessoa", from: at(1), to: at(20) }] });
    expect(await ownTurns(caio.id)).toEqual([]);

    const tab = async (key: string, speaker: string, seconds: number, text: string) => {
      await database.pool.query("INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, $2, to_timestamp($3::double precision / 1000), 'tab', $4, $5)", [meetingId, key, at(seconds), speaker, text]);
      await sealWrittenRows(database.pool, { meetingId });
    };
    await tab("tab-pessoas-00001", "Pessoa 1", 1, "uma fala comprida do falcone sobre o baralho da gaveta");
    await tab("tab-pessoas-00002", "Pessoa 2", 10.5, "a nadia fala da lanterna de cabeça que levaria");
    await endMeeting(database.pool, meetingId, "stopped", new Date(at(30)));

    const naming = await nameSpeakersFromMeet(database.pool, meetingId);
    expect([...naming.byLabel].sort()).toEqual([
      ["Pessoa 1", "Falcone"],
      ["Pessoa 2", "Nadia Kessler"],
    ]);
    expect((await listTranscriptLines(database.pool, meetingId)).map((line) => line.speaker)).toEqual(["Falcone", "Nadia Kessler"]);
    expect([...naming.participants]).toEqual([["Falcone", "spaces/x/devices/1"]]);
  });

  it("the app reads the turns of its own sealed recording span, without the name of who records", async () => {
    const started = new Date(Date.now() - 50 * 60_000);
    const at = (seconds: number) => started.getTime() + seconds * 1000;
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "", source: "app", now: started });
    await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [meetingId]);
    await send(liaToken, {
      room: "cif-rada-sal",
      turns: [
        { key: "e2e-1", speaker: "Bia Prado", from: at(5), to: at(12) },
        { key: "e2e-2", speaker: "Davi Lins", from: at(14), to: at(20) },
        { key: "e2e-3", speaker: "Lia Moreira", from: at(21), to: at(25) },
      ],
    });
    await database.pool.query(
      `INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, participant_id, started_at, ended_at)
       VALUES ($1, 'e2e-fora', 'cif-rada-sal', 'Fora do Trecho', '', to_timestamp($2::double precision / 1000), to_timestamp($3::double precision / 1000))`,
      [lia.id, at(-1800), at(-1790)],
    );
    await sealWrittenRows(database.pool, { userId: lia.id });
    const liaApp = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    const caioApp = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    const read = async (token: string, id: string, query: string) => {
      const { GET } = await import("@/app/api/app/e2e/meetings/[id]/speaker-turns/route");
      return GET(new Request(`http://aveia.test/api/app/e2e/meetings/${id}/speaker-turns?${query}`, { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({ id }) });
    };
    process.env.AVEIA_E2E = "on";
    try {
      const answer = await read(liaApp, meetingId, `from=${at(0)}&to=${at(30)}`);
      expect(answer.status).toBe(200);
      expect(((await answer.json()) as { turns: unknown[] }).turns).toEqual([
        { speaker: "Bia Prado", from: at(5), to: at(12) },
        { speaker: "Davi Lins", from: at(14), to: at(20) },
      ]);
      expect((await read(caioApp, meetingId, `from=${at(0)}&to=${at(30)}`)).status).toBe(404);
      expect((await read(liaApp, meetingId, `from=${at(30)}&to=${at(0)}`)).status).toBe(400);
      expect((await read(liaApp, meetingId, "from=abc")).status).toBe(400);
    } finally {
      delete process.env.AVEIA_E2E;
    }
  });
});
