import { rm } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { dropCaptionLinesCoveredByAudio } from "@/lib/capture";
import { createMeeting, endMeeting } from "@/lib/meetings";
import { createDeviceToken } from "@/lib/users";
import { queryMeeting, sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Headers = Record<string, string>;

const BASE = "http://aveia.test";
const SCRIBE_URL = "https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false";
const ROOM = "abc-defg-hij";

describe.skipIf(!hasTestDatabase)("sem transcrição ao vivo e com uma captura por chamada", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const tokens = { lia: "", caio: "", liaExtension: "" };
  const previousEnv = { ...process.env };
  let dataDir = "";
  let scribeCalls = 0;

  const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}` });

  const postChunk = async (token: string, id: string, at: number) => {
    const { POST } = await import("@/app/api/app/meetings/[id]/chunk/route");
    return POST(new Request(`${BASE}/api/app/meetings/${id}/chunk?source=mic&at=${at}`, { method: "POST", headers: { ...bearer(token), "content-type": "audio/wav" }, body: new Uint8Array([1, 2, 3]) }), {
      params: Promise.resolve({ id }),
    });
  };

  const postCallAudio = async (token: string, id: string, at: number) => {
    const { POST } = await import("@/app/api/app/meetings/[id]/call-audio/route");
    return POST(new Request(`${BASE}/api/app/meetings/${id}/call-audio?at=${at}`, { method: "POST", headers: { ...bearer(token), "content-type": "audio/wav" }, body: new Uint8Array([1, 2, 3]) }), {
      params: Promise.resolve({ id }),
    });
  };

  const postAudioDone = async (token: string, id: string) => {
    const { POST } = await import("@/app/api/app/meetings/[id]/audio-done/route");
    return POST(new Request(`${BASE}/api/app/meetings/${id}/audio-done`, { method: "POST", headers: bearer(token) }), { params: Promise.resolve({ id }) });
  };

  const postSpeakers = async (token: string, body: unknown) => {
    const { POST } = await import("@/app/api/ext/speakers/route");
    return POST(new Request(`${BASE}/api/ext/speakers`, { method: "POST", headers: { ...bearer(token), "content-type": "application/json" }, body: JSON.stringify(body) }));
  };

  const meetingRow = async (id: string) =>
    (
      await database.pool.query<{ state: string; ended_reason: string | null; capture_of: string | null }>(
        "SELECT state, ended_reason, capture_of FROM meetings WHERE id = $1",
        [id],
      )
    ).rows[0]!;

  const spoken = async (id: string) =>
    (await queryMeeting<{ text: string }>(database.pool, "SELECT text FROM transcript_lines WHERE meeting_id = $1 AND source IN ('mic', 'tab') ORDER BY at, key", [id])).rows.map(
      (row) => row.text,
    );

  const until = async (check: () => Promise<boolean>, timeoutMs = 15_000) => {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw new Error("A condição não chegou a tempo.");
  };

  const sameRoom = async (ownerId: string, speaker: string, from: Date) => {
    await database.pool.query(
      `INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, participant_id, started_at, ended_at)
       VALUES ($1, $2, $3, $4, '', $5, $6)`,
      [ownerId, `${ownerId}-${from.getTime()}`, ROOM, speaker, from, new Date(from.getTime() + 60_000)],
    );
    await sealWrittenRows(database.pool, { userId: ownerId });
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    dataDir = `/tmp/aveia-test-capture-${database.name}`;
    process.env.DATABASE_URL = database.url;
    process.env.DATA_DIR = dataDir;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    delete process.env.AVEIA_LIVE_TRANSCRIPTION;
    delete process.env.AVEIA_MEET_CAPTIONS;
    delete process.env.ELEVENLABS_KEYTERMS;
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    vi.stubGlobal("fetch", async (url: string) => {
      if (String(url) === SCRIBE_URL) scribeCalls += 1;
      return new Response(
        JSON.stringify({
          text: "combinado, fecho o piloto amanhã",
          words: [
            { text: "combinado,", type: "word", start: 1, end: 1.4, speaker_id: "speaker_0" },
            { text: " ", type: "spacing", start: 1.4, end: 1.5, speaker_id: "speaker_0" },
            { text: "fecho", type: "word", start: 1.5, end: 1.8, speaker_id: "speaker_0" },
            { text: " ", type: "spacing", start: 1.8, end: 1.9, speaker_id: "speaker_0" },
            { text: "amanhã", type: "word", start: 1.9, end: 2.3, speaker_id: "speaker_0" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    });
  });

  afterEach(() => {
    scribeCalls = 0;
  });

  afterAll(async () => {
    vi.unstubAllGlobals();
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await rm(dataDir, { recursive: true, force: true });
    await database.drop();
  });

  it("durante a gravação o trecho de áudio fica guardado e não vai para a ElevenLabs", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Sem ao vivo", source: "app", extRoomId: "app:sem-ao-vivo" });
    const response = await postChunk(tokens.lia, meetingId, Date.now() - 1000);
    expect(await response.json()).toMatchObject({ status: "pending" });
    expect(scribeCalls).toBe(0);
    expect(await spoken(meetingId)).toEqual([]);
    await endMeeting(database.pool, meetingId, "stopped");
  });

  it("a legenda do Meet entra como fala ao vivo e sai quando a transcrição do áudio chega", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Com legenda", source: "app", extRoomId: "app:com-legenda" });
    const seenAt = Date.now() - 2000;
    const first = await postSpeakers(tokens.liaExtension, { room: ROOM, turns: [], captions: [{ key: "s1-c1", speaker: "Caio Tavares", text: "Bom dia, pessoal", seenAt }] });
    expect(await first.json()).toMatchObject({ recording: true, meetingId, readCaptions: true, captionsKept: 1 });
    const live = await queryMeeting<{ source: string; speaker: string; text: string }>(database.pool, "SELECT source, speaker, text FROM transcript_lines WHERE meeting_id = $1", [meetingId]);
    expect(live.rows).toEqual([{ source: "caption", speaker: "Caio Tavares", text: "Bom dia, pessoal" }]);

    process.env.AVEIA_MEET_CAPTIONS = "off";
    const off = await postSpeakers(tokens.liaExtension, { room: ROOM, turns: [], captions: [{ key: "s1-c2", speaker: "Caio Tavares", text: "Desligado", seenAt }] });
    delete process.env.AVEIA_MEET_CAPTIONS;
    expect(await off.json()).toMatchObject({ recording: true, readCaptions: false, captionsKept: 0 });

    expect(await dropCaptionLinesCoveredByAudio(database.pool, meetingId)).toBe(0);
    await database.pool.query(
      "INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, 'tab-1', now(), 'tab', 'Pessoa 1', 'Bom dia, pessoal')",
      [meetingId],
    );
    await sealWrittenRows(database.pool, { meetingId });
    expect(await dropCaptionLinesCoveredByAudio(database.pool, meetingId)).toBe(1);
    await endMeeting(database.pool, meetingId, "stopped");
  });

  it("duas pessoas da empresa na mesma chamada: só a gravação mais longa vai para a ElevenLabs, e a outra recebe a transcrição", async () => {
    const now = Date.now();
    const liaStart = new Date(now - 20 * 60_000);
    const caioStart = new Date(now - 19 * 60_000);
    const liaId = await createMeeting(database.pool, { ownerId: lia.id, title: "Planejamento", source: "app", extRoomId: "app:lia-plan", now: liaStart });
    const caioId = await createMeeting(database.pool, { ownerId: caio.id, title: "Planejamento", source: "app", extRoomId: "app:caio-plan", now: caioStart });
    await sameRoom(lia.id, "Caio Tavares", new Date(now - 18 * 60_000));
    await sameRoom(caio.id, "Lia Moreira", new Date(now - 18 * 60_000));
    await database.pool.query("UPDATE meetings SET last_beat_at = now() WHERE id = $1", [liaId]);

    await endMeeting(database.pool, caioId, "receiving-app-audio", new Date(now - 5 * 60_000));
    expect(await (await postCallAudio(tokens.caio, caioId, caioStart.getTime())).json()).toEqual({ replaced: 0, held: true });
    expect(await (await postAudioDone(tokens.caio, caioId)).json()).toEqual({ summarizing: true });
    await until(async () => (await meetingRow(caioId)).ended_reason === "waiting-capture");
    expect(scribeCalls).toBe(0);

    await endMeeting(database.pool, liaId, "receiving-app-audio");
    expect(await (await postCallAudio(tokens.lia, liaId, liaStart.getTime())).json()).toEqual({ replaced: 0, held: true });
    expect(await (await postAudioDone(tokens.lia, liaId)).json()).toEqual({ summarizing: true });

    await until(async () => (await spoken(caioId)).length > 0);
    expect((await meetingRow(caioId)).capture_of).toBe(liaId);
    expect((await meetingRow(liaId)).capture_of).toBeNull();
    expect(await spoken(caioId)).toEqual(await spoken(liaId));
    expect(scribeCalls).toBe(1);
    const held = await database.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM held_call_audio WHERE meeting_id = ANY($1::text[])", [[liaId, caioId]]);
    expect(held.rows[0]?.total).toBe(0);
    await until(async () => (await meetingRow(liaId)).state !== "summarizing" && (await meetingRow(caioId)).state !== "summarizing");
  });

  it("sozinha na chamada, a gravação é transcrita no fim como antes", async () => {
    const start = new Date(Date.now() - 10 * 60_000);
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Sozinha", source: "app", extRoomId: "app:sozinha", now: start });
    await endMeeting(database.pool, meetingId, "receiving-app-audio");
    expect(await (await postCallAudio(tokens.lia, meetingId, start.getTime())).json()).toEqual({ replaced: 0, held: true });
    await postAudioDone(tokens.lia, meetingId);
    await until(async () => (await spoken(meetingId)).length > 0);
    expect(scribeCalls).toBe(1);
    expect((await meetingRow(meetingId)).capture_of).toBeNull();
    await until(async () => (await meetingRow(meetingId)).state !== "summarizing");
  });
});
