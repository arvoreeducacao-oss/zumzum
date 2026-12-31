import { randomBytes } from "node:crypto";
import { access, rm } from "node:fs/promises";
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { LIMITS } from "@/lib/config";
import { composeNotes } from "@/lib/notes/generate";
import { reprocessPendingChunks } from "@/lib/chunks";
import { elevenLabsSettings, elevenLabsTranscriber } from "@/lib/elevenlabs";
import { continueAppMeeting } from "@/lib/ext-captions";
import { countOutsideSpeakers, createMeeting, endMeeting, moveMeetingToTrash, upsertCaptionLines } from "@/lib/meetings";
import { savePreferences } from "@/lib/preferences";
import { createDeviceToken } from "@/lib/users";
import { queryMeeting, sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Headers = Record<string, string>;

const BASE = "http://aveia.test";
const SCRIBE_URL = "https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false";

describe.skipIf(!hasTestDatabase)("áudio do app nativo transcrito no servidor", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const tokens = { lia: "", caio: "", liaExtension: "", liaMcp: "" };
  let appMeetingId: string;
  let siteAudioId: string;
  let captionsId: string;
  let trashedAppId: string;
  let endedLongAgoId: string;
  const previousEnv = { ...process.env };
  let dataDir = "";

  const bearer = (token: string): Headers => ({ authorization: `Bearer ${token}` });

  const postChunk = async (headers: Headers, id: string, query: string, body: Uint8Array<ArrayBuffer> = new Uint8Array([1, 2, 3]), mime = "audio/webm") => {
    const { POST } = await import("@/app/api/app/meetings/[id]/chunk/route");
    return POST(new Request(`${BASE}/api/app/meetings/${id}/chunk?${query}`, { method: "POST", headers: { ...headers, "content-type": mime }, body }), {
      params: Promise.resolve({ id }),
    });
  };

  const postCallAudio = async (headers: Headers, id: string, at: number, body: Uint8Array<ArrayBuffer> = new Uint8Array([1, 2, 3]), mime = "audio/wav") => {
    const { POST } = await import("@/app/api/app/meetings/[id]/call-audio/route");
    return POST(new Request(`${BASE}/api/app/meetings/${id}/call-audio?at=${at}`, { method: "POST", headers: { ...headers, "content-type": mime }, body }), {
      params: Promise.resolve({ id }),
    });
  };

  const postMicAudio = async (headers: Headers, id: string, at: number, body: Uint8Array<ArrayBuffer> = new Uint8Array([1, 2, 3]), mime = "audio/flac") => {
    const { POST } = await import("@/app/api/app/meetings/[id]/mic-audio/route");
    return POST(new Request(`${BASE}/api/app/meetings/${id}/mic-audio?at=${at}`, { method: "POST", headers: { ...headers, "content-type": mime }, body }), {
      params: Promise.resolve({ id }),
    });
  };

  const getMe = async (headers: Headers) => {
    const { GET } = await import("@/app/api/app/me/route");
    return GET(new Request(`${BASE}/api/app/me`, { headers }));
  };

  const stubElevenLabs = (payload: unknown) => {
    const calls: { url: string; form: FormData }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { body: FormData }) => {
      calls.push({ url: String(url), form: init.body });
      return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
    });
    return calls;
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    dataDir = `/tmp/aveia-test-data-${database.name}`;
    process.env.DATABASE_URL = database.url;
    process.env.DATA_DIR = dataDir;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_ADMIN_EMAILS;
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_KEYTERMS;
    delete process.env.AVEIA_APP_URL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    tokens.liaMcp = (await createDeviceToken(database.pool, lia.id, "Claude da Lia", "mcp")).token;
    appMeetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Pelo app", source: "app", extRoomId: "app:sessao-1" });
    siteAudioId = await createMeeting(database.pool, { ownerId: lia.id, title: "Pelo site", source: "audio", audioSources: ["mic"] });
    captionsId = await createMeeting(database.pool, { ownerId: lia.id, title: "Pelo Meet", source: "captions" });
    trashedAppId = await createMeeting(database.pool, { ownerId: lia.id, title: "Na lixeira", source: "app", extRoomId: "app:sessao-2" });
    await endMeeting(database.pool, trashedAppId, "stopped");
    await moveMeetingToTrash(database.pool, trashedAppId);
    endedLongAgoId = await createMeeting(database.pool, { ownerId: lia.id, title: "Antiga", source: "app", extRoomId: "app:sessao-3", now: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000) });
    await endMeeting(database.pool, endedLongAgoId, "stopped", new Date(Date.now() - 2 * 24 * 60 * 60 * 1000));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.ELEVENLABS_API_KEY;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await rm(dataDir, { recursive: true, force: true });
    await database.drop();
  });

  it("só o token do app entra: header do proxy forjado, token da extensão, do MCP e nada dão 401", async () => {
    const forged = { "x-auth-request-email": lia.email };
    const at = Date.now();
    for (const headers of [forged, bearer(tokens.liaExtension), bearer(tokens.liaMcp), {}]) {
      for (const response of [await postChunk(headers, appMeetingId, `source=mic&at=${at}`), await postCallAudio(headers, appMeetingId, at), await getMe(headers)]) {
        expect(response.status).toBe(401);
        expect(await response.json()).toMatchObject({ error: "unauthenticated" });
      }
    }
    const rows = await database.pool.query("SELECT count(*)::int AS total FROM audio_chunks");
    expect(rows.rows[0]?.total).toBe(0);
  });

  it("o token do app não entra na rota de áudio do site", async () => {
    const { POST } = await import("@/app/api/meetings/[id]/chunk/route");
    const response = await POST(
      new Request(`${BASE}/api/meetings/${siteAudioId}/chunk?source=mic&at=${Date.now()}`, { method: "POST", headers: { ...bearer(tokens.lia), "content-type": "audio/webm" }, body: new Uint8Array([1]) }),
      { params: Promise.resolve({ id: siteAudioId }) },
    );
    expect(response.status).toBe(401);
  });

  it("reunião de outra pessoa e id inválido dão 404; só aceita reunião do app, fora da lixeira e até um dia depois do fim", async () => {
    const at = Date.now();
    expect((await postChunk(bearer(tokens.caio), appMeetingId, `source=mic&at=${at}`)).status).toBe(404);
    expect((await postCallAudio(bearer(tokens.caio), appMeetingId, at)).status).toBe(404);
    expect((await postChunk(bearer(tokens.lia), "nao-e-id", `source=mic&at=${at}`)).status).toBe(404);
    for (const id of [siteAudioId, captionsId, trashedAppId, endedLongAgoId]) {
      const response = await postChunk(bearer(tokens.lia), id, `source=mic&at=${at}`);
      expect(response.status, id).toBe(400);
    }
    const rows = await database.pool.query("SELECT count(*)::int AS total FROM audio_chunks");
    expect(rows.rows[0]?.total).toBe(0);
  });

  it("recusa trecho sem source, sem at, que não é áudio, vazio ou maior que o limite", async () => {
    const at = Date.now();
    expect((await postChunk(bearer(tokens.lia), appMeetingId, `source=system&at=${at}`)).status).toBe(400);
    expect((await postChunk(bearer(tokens.lia), appMeetingId, "source=mic")).status).toBe(400);
    expect((await postChunk(bearer(tokens.lia), appMeetingId, `source=mic&at=${at + 60 * 60 * 1000}`)).status).toBe(400);
    expect((await postChunk(bearer(tokens.lia), appMeetingId, `source=mic&at=${at}`, new Uint8Array([1]), "text/plain")).status).toBe(400);
    expect((await postChunk(bearer(tokens.lia), appMeetingId, `source=mic&at=${at}`, new Uint8Array())).status).toBe(400);
    const tooBig = await postChunk(bearer(tokens.lia), appMeetingId, `source=mic&at=${at}`, new Uint8Array(LIMITS.audioChunkBytes + 1));
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toMatchObject({ error: "too-large" });
    const rows = await database.pool.query("SELECT count(*)::int AS total FROM audio_chunks");
    expect(rows.rows[0]?.total).toBe(0);
  });

  it("sem transcritor no servidor, o trecho fica guardado como pendente e /me diz que o servidor não transcreve", async () => {
    const me = await (await getMe(bearer(tokens.lia))).json();
    expect(me).toEqual({ email: lia.email, name: "Lia Moreira", appUrl: null, serverTranscription: false, speakerSeparation: false, liveTranscript: true, endToEnd: false, organization: { name: "empresa", emailExample: "nome@exemplo.com", phoneApp: "app" } });
    const at = Date.now() - 5000;
    const response = await postChunk(bearer(tokens.lia), appMeetingId, `source=mic&at=${at}&ms=5000`);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ status: "pending", duplicate: false, text: null, lines: [] });
    const again = await postChunk(bearer(tokens.lia), appMeetingId, `source=mic&at=${at}&ms=5000`);
    expect(await again.json()).toEqual({ status: "pending", duplicate: true, text: null, lines: [] });
    const rows = await database.pool.query<{ state: string; file_path: string | null }>("SELECT state, file_path FROM audio_chunks WHERE meeting_id = $1", [appMeetingId]);
    expect(rows.rows).toEqual([{ state: "pending", file_path: expect.stringContaining(appMeetingId) }]);
  });

  it("com a chave da ElevenLabs no servidor, transcreve o microfone com o nome da dona e o som do sistema como Chamada, sem apagar as falas de texto", async () => {
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    const me = await (await getMe(bearer(tokens.lia))).json();
    expect(me).toMatchObject({ serverTranscription: true, speakerSeparation: true });
    await upsertCaptionLines(database.pool, appMeetingId, [{ key: "texto-0", speaker: "Lia Moreira", text: "fala que veio como texto", seenAt: Date.now() - 20_000 }]);
    const calls = stubElevenLabs({ text: "vamos fechar o piloto", words: [] });
    const micAt = Date.now() - 4000;
    const mic = await postChunk(bearer(tokens.lia), appMeetingId, `source=mic&at=${micAt}`);
    expect(await mic.json()).toEqual({
      status: "transcribed",
      duplicate: false,
      text: "vamos fechar o piloto",
      lines: [{ key: `audio:mic:${micAt}`, at: new Date(micAt).toISOString(), source: "mic", speaker: "Lia Moreira", text: "vamos fechar o piloto", updatedAt: expect.any(String) }],
    });
    const micAgain = await postChunk(bearer(tokens.lia), appMeetingId, `source=mic&at=${micAt}`);
    expect(await micAgain.json()).toMatchObject({ status: "transcribed", duplicate: true, text: null, lines: [{ speaker: "Lia Moreira", text: "vamos fechar o piloto" }] });
    const tabCalls = stubElevenLabs({ text: "combinado, mando amanhã", words: [] });
    const tab = await postChunk(bearer(tokens.lia), appMeetingId, `source=tab&at=${micAt + 1000}`);
    expect(await tab.json()).toMatchObject({ status: "transcribed", text: "combinado, mando amanhã", lines: [{ source: "tab", speaker: "Chamada" }] });
    expect([...calls, ...tabCalls].map((call) => call.url)).toEqual([SCRIBE_URL, SCRIBE_URL]);
    const flac = await postCallAudio(bearer(tokens.lia), appMeetingId, micAt, new Uint8Array([1, 2, 3]), "audio/flac");
    expect(flac.status).toBe(200);
    const sent = tabCalls[1]?.form.get("file") as File;
    expect([sent.name, sent.type]).toEqual(["audio.flac", "audio/flac"]);
    const lines = await queryMeeting<{ source: string; speaker: string; text: string }>(
      database.pool,
      "SELECT source, speaker, text FROM transcript_lines WHERE meeting_id = $1 ORDER BY at",
      [appMeetingId],
    );
    expect(lines.rows).toEqual([
      { source: "caption", speaker: "Lia Moreira", text: "fala que veio como texto" },
      { source: "mic", speaker: "Lia Moreira", text: "vamos fechar o piloto" },
      { source: "tab", speaker: "Chamada", text: "combinado, mando amanhã" },
    ]);
    const beat = await database.pool.query<{ last_beat_at: Date }>("SELECT last_beat_at FROM meetings WHERE id = $1", [appMeetingId]);
    expect(Date.now() - beat.rows[0]!.last_beat_at.getTime()).toBeLessThan(10_000);
  });

  it("tira do microfone o eco da caixa de som, chegue ele antes ou depois da chamada, e deixa a repetição de verdade", async () => {
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Com caixa de som", source: "app", extRoomId: "app:eco" });
    const sendAs = async (source: "mic" | "tab", at: number, text: string) => {
      stubElevenLabs({ text, words: [] });
      const response = await postChunk(bearer(tokens.lia), meetingId, `source=${source}&at=${at}`);
      vi.unstubAllGlobals();
      return response.json();
    };
    const start = Date.now() - 60_000;
    const echoFirst = await sendAs("mic", start, "o barco de papel desceu o rio até a ponte velha");
    expect(echoFirst.lines).toHaveLength(1);
    await sendAs("tab", start - 300, "O barco de papel desceu o rio até a ponte velha.");
    await sendAs("tab", start + 20_000, "a feira de ciências começa na sexta às nove");
    const echoAfter = await sendAs("mic", start + 20_400, "a feira de ciências começa na sexta às nove");
    expect(echoAfter).toMatchObject({ status: "transcribed", lines: [] });
    await sendAs("mic", start + 25_000, "a feira de ciências começa na sexta às nove");
    await sendAs("mic", start + 30_000, "então eu levo o cartaz e a cola");
    const lines = await queryMeeting<{ source: string; speaker: string; text: string }>(
      database.pool,
      "SELECT source, speaker, text FROM transcript_lines WHERE meeting_id = $1 ORDER BY at",
      [meetingId],
    );
    expect(lines.rows).toEqual([
      { source: "tab", speaker: "Chamada", text: "O barco de papel desceu o rio até a ponte velha." },
      { source: "tab", speaker: "Chamada", text: "a feira de ciências começa na sexta às nove" },
      { source: "mic", speaker: "Lia Moreira", text: "a feira de ciências começa na sexta às nove" },
      { source: "mic", speaker: "Lia Moreira", text: "então eu levo o cartaz e a cola" },
    ]);
    const chunks = await database.pool.query<{ state: string }>("SELECT state FROM audio_chunks WHERE meeting_id = $1", [meetingId]);
    expect(chunks.rows.every((chunk) => chunk.state === "transcribed")).toBe(true);
  });

  it("depois de separar quem fala, tira do microfone o eco que só aparece nas falas separadas", async () => {
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Eco e separação", source: "app", extRoomId: "app:eco-separado" });
    const at = Date.now() - 30_000;
    stubElevenLabs({ text: "a horta da escola já tem tomate maduro", words: [] });
    await postChunk(bearer(tokens.lia), meetingId, `source=mic&at=${at + 2000}`);
    vi.unstubAllGlobals();
    const words = "A horta da escola já tem tomate maduro.".split(" ");
    stubElevenLabs({
      text: "",
      words: words.flatMap((text, index) => [
        { text, type: "word", start: 2 + index * 0.3, end: 2.25 + index * 0.3, speaker_id: "speaker_0" },
        { text: " ", type: "spacing", start: 2.25 + index * 0.3, end: 2.3 + index * 0.3, speaker_id: "speaker_0" },
      ]),
    });
    const response = await postCallAudio(bearer(tokens.lia), meetingId, at);
    expect(await response.json()).toEqual({ replaced: 1 });
    const lines = await queryMeeting<{ source: string; speaker: string }>(database.pool, "SELECT source, speaker FROM transcript_lines WHERE meeting_id = $1 ORDER BY at", [meetingId]);
    expect(lines.rows).toEqual([{ source: "tab", speaker: "Pessoa 1" }]);
  });

  it("quem escolheu o modelo do servidor não manda para a ElevenLabs e não separa quem fala", async () => {
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    await savePreferences(database.pool, caio.id, { transcriber: "server" });
    const me = await (await getMe(bearer(tokens.caio))).json();
    expect(me).toMatchObject({ serverTranscription: false, speakerSeparation: false });
    const caioMeeting = await createMeeting(database.pool, { ownerId: caio.id, title: "Do Caio", source: "app", extRoomId: "app:caio" });
    const calls = stubElevenLabs({ text: "não devia chegar aqui" });
    const chunk = await postChunk(bearer(tokens.caio), caioMeeting, `source=mic&at=${Date.now() - 1000}`);
    expect(await chunk.json()).toEqual({ status: "pending", duplicate: false, text: null, lines: [] });
    const call = await postCallAudio(bearer(tokens.caio), caioMeeting, Date.now() - 1000);
    expect(call.status).toBe(400);
    expect(calls).toEqual([]);
  });

  it("separa quem fala no som do sistema e troca só as falas da chamada", async () => {
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    const calls = stubElevenLabs({
      text: "",
      words: [
        { text: "Bom", type: "word", start: 0, end: 0.3, speaker_id: "speaker_0" },
        { text: " ", type: "spacing", start: 0.3, end: 0.31, speaker_id: "speaker_0" },
        { text: "dia.", type: "word", start: 0.31, end: 0.6, speaker_id: "speaker_0" },
        { text: "Oi.", type: "word", start: 5, end: 5.4, speaker_id: "speaker_1" },
      ],
    });
    const at = Date.now() - 10_000;
    const response = await postCallAudio(bearer(tokens.lia), appMeetingId, at, new Uint8Array([1, 2, 3]), "audio/ogg; codecs=opus");
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ replaced: 2 });
    expect(calls[0]?.form.get("diarize")).toBe("true");
    const sent = calls[0]?.form.get("file") as File;
    expect([sent.name, sent.type]).toEqual(["audio.ogg", "audio/ogg"]);
    const lines = await queryMeeting<{ source: string; speaker: string }>(database.pool, "SELECT source, speaker FROM transcript_lines WHERE meeting_id = $1 ORDER BY at", [appMeetingId]);
    expect(lines.rows.filter((line) => line.source !== "tab")).toEqual([
      { source: "caption", speaker: "Lia Moreira" },
      { source: "mic", speaker: "Lia Moreira" },
    ]);
    expect(lines.rows.filter((line) => line.source === "tab").map((line) => line.speaker)).toEqual(["Pessoa 1", "Pessoa 2"]);
  });

  it("separar quem fala recusa reunião parada, instante fora da gravação, arquivo que não é áudio e arquivo maior que o limite", async () => {
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    const calls = stubElevenLabs({ text: "", words: [] });
    expect((await postCallAudio(bearer(tokens.lia), endedLongAgoId, Date.now() - 1000)).status).toBe(400);
    expect((await postCallAudio(bearer(tokens.lia), siteAudioId, Date.now() - 1000)).status).toBe(400);
    expect((await postCallAudio(bearer(tokens.lia), appMeetingId, Date.now() + 60_000)).status).toBe(400);
    expect((await postCallAudio(bearer(tokens.lia), appMeetingId, Date.now() - 1000, new Uint8Array([1]), "video/mp4")).status).toBe(400);
    const tooBig = await postCallAudio(bearer(tokens.lia), appMeetingId, Date.now() - 1000, new Uint8Array(LIMITS.callAudioBytes + 1));
    expect(tooBig.status).toBe(413);
    expect(calls).toEqual([]);
  });

  it("reunião do app com áudio ainda sem texto falha como áudio pendente; sem fala nenhuma falha como sem fala", async () => {
    const template = { name: "Padrão", context: "", sections: [] };
    const withAudio = await createMeeting(database.pool, { ownerId: lia.id, title: "Só áudio", source: "app", extRoomId: "app:so-audio" });
    await postChunk(bearer(tokens.lia), withAudio, `source=mic&at=${Date.now() - 1000}`);
    await expect(composeNotes(database.pool, withAudio, template, null)).rejects.toMatchObject({ failure: "audio-pending" });
    const textOnly = await createMeeting(database.pool, { ownerId: lia.id, title: "Só texto", source: "app", extRoomId: "app:so-texto" });
    await expect(composeNotes(database.pool, textOnly, template, null)).rejects.toMatchObject({ failure: "no-speech" });
  });

  it("separar quem fala resolve os trechos do som do sistema ainda pendentes, sem fala Chamada duplicada no fim", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Trecho pendente", source: "app", extRoomId: "app:pendente" });
    const tabAt = Date.now() - 8000;
    expect(await (await postChunk(bearer(tokens.lia), meetingId, `source=tab&at=${tabAt}`)).json()).toMatchObject({ status: "pending" });
    const before = await database.pool.query<{ file_path: string }>("SELECT file_path FROM audio_chunks WHERE meeting_id = $1", [meetingId]);
    const filePath = before.rows[0]!.file_path;
    await access(filePath);
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    stubElevenLabs({ text: "", words: [{ text: "Tudo certo.", type: "word", start: 0, end: 1, speaker_id: "speaker_0" }] });
    expect(await (await postCallAudio(bearer(tokens.lia), meetingId, tabAt)).json()).toEqual({ replaced: 1 });
    const after = await database.pool.query<{ state: string; file_path: string | null }>("SELECT state, file_path FROM audio_chunks WHERE meeting_id = $1", [meetingId]);
    expect(after.rows).toEqual([{ state: "transcribed", file_path: null }]);
    await expect(access(filePath)).rejects.toThrow();
    stubElevenLabs({ text: "fala que não pode voltar", words: [] });
    const reprocessed = await reprocessPendingChunks(database.pool, meetingId, elevenLabsTranscriber(elevenLabsSettings()!), () => "Chamada");
    expect(reprocessed).toEqual({ transcribed: 0, stillPending: 0 });
    const lines = await queryMeeting<{ speaker: string }>(database.pool, "SELECT speaker FROM transcript_lines WHERE meeting_id = $1", [meetingId]);
    expect(lines.rows).toEqual([{ speaker: "Pessoa 1" }]);
  });

  it("depois de separar quem fala, trecho novo do som do sistema dá 409 e não grava fala; o microfone continua", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Já separada", source: "app", extRoomId: "app:separada" });
    process.env.ELEVENLABS_API_KEY = "chave-de-teste";
    stubElevenLabs({ text: "", words: [{ text: "Oi.", type: "word", start: 0, end: 1, speaker_id: "speaker_0" }] });
    await postCallAudio(bearer(tokens.lia), meetingId, Date.now() - 5000);
    const calls = stubElevenLabs({ text: "chegou atrasado", words: [] });
    const late = await postChunk(bearer(tokens.lia), meetingId, `source=tab&at=${Date.now() - 4000}`);
    expect(late.status).toBe(409);
    expect(await late.json()).toMatchObject({ error: "speakers-separated" });
    expect(calls).toEqual([]);
    const mic = await postChunk(bearer(tokens.lia), meetingId, `source=mic&at=${Date.now() - 3000}`);
    expect(await mic.json()).toMatchObject({ status: "transcribed", text: "chegou atrasado" });
    const chunks = await database.pool.query<{ source: string }>("SELECT source FROM audio_chunks WHERE meeting_id = $1", [meetingId]);
    expect(chunks.rows).toEqual([{ source: "mic" }]);
  });

  it("o aviso de pessoas de fora conta as vozes do som do sistema na reunião do app, e só nela", async () => {
    const appMeeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Com cliente", source: "app", extRoomId: "app:cliente" });
    const siteMeeting = await createMeeting(database.pool, { ownerId: lia.id, title: "Pelo site", source: "audio", audioSources: ["mic", "tab"] });
    for (const id of [appMeeting, siteMeeting]) {
      await database.pool.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES
           ($1, 'm', now(), 'mic', 'Lia Moreira', 'oi'),
           ($1, 't1', now(), 'tab', 'Pessoa 1', 'olá'),
           ($1, 't2', now(), 'tab', 'Pessoa 2', 'bom dia')`,
        [id],
      );
      await sealWrittenRows(database.pool, { meetingId: id });
    }
    expect(await countOutsideSpeakers(database.pool, appMeeting)).toBe(2);
    expect(await countOutsideSpeakers(database.pool, siteMeeting)).toBe(0);
  });

  describe("a separação de vozes nunca apaga fala da chamada que ela não cobre", () => {
    const MINUTE = 60_000;

    const meetingWithCallLines = async (source: "app" | "audio", title: string) => {
      const startedAt = Date.now() - 30 * MINUTE;
      const id =
        source === "app"
          ? await createMeeting(database.pool, { ownerId: lia.id, title, source: "app", extRoomId: `app:${title}`, now: new Date(startedAt) })
          : await createMeeting(database.pool, { ownerId: lia.id, title, source: "audio", audioSources: ["mic", "tab"], now: new Date(startedAt) });
      await database.pool.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES
           ($1, 'tab-1', to_timestamp(($2::bigint + 60000)::double precision / 1000), 'tab', 'Chamada', 'começo da chamada'),
           ($1, 'tab-2', to_timestamp(($2::bigint + 1500000)::double precision / 1000), 'tab', 'Chamada', 'fim da chamada'),
           ($1, 'mic-1', to_timestamp(($2::bigint + 120000)::double precision / 1000), 'mic', 'Lia Moreira', 'minha fala')`,
        [id, startedAt],
      );
      await sealWrittenRows(database.pool, { meetingId: id });
      return { id, startedAt };
    };

    const callLines = async (id: string) =>
      (await queryMeeting<{ speaker: string; text: string }>(database.pool, "SELECT speaker, text FROM transcript_lines WHERE meeting_id = $1 AND source = 'tab' ORDER BY at", [id])).rows;

    const postSiteCallAudio = async (id: string, at: number) => {
      const { POST } = await import("@/app/api/meetings/[id]/call-audio/route");
      return POST(
        new Request(`${BASE}/api/meetings/${id}/call-audio?at=${at}`, {
          method: "POST",
          headers: { "x-auth-request-email": lia.email, "content-type": "audio/webm" },
          body: new Uint8Array([1, 2, 3]),
        }),
        { params: Promise.resolve({ id }) },
      );
    };

    const originalLines = [
      { speaker: "Chamada", text: "começo da chamada" },
      { speaker: "Chamada", text: "fim da chamada" },
    ];

    it("corpo que chegou menor que o Content-Length dá 413 e não troca nada", async () => {
      const { id, startedAt } = await meetingWithCallLines("app", "corpo-cortado");
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const calls = stubElevenLabs({ text: "", words: [{ text: "Oi.", type: "word", start: 0, end: 1, speaker_id: "speaker_0" }] });
      const { POST } = await import("@/app/api/app/meetings/[id]/call-audio/route");
      const response = await POST(
        new Request(`${BASE}/api/app/meetings/${id}/call-audio?at=${startedAt}`, {
          method: "POST",
          headers: { ...bearer(tokens.lia), "content-type": "audio/flac", "content-length": "88000000" },
          body: new Uint8Array(1024),
        }),
        { params: Promise.resolve({ id }) },
      );
      expect(response.status).toBe(413);
      expect(await response.json()).toMatchObject({ error: "truncated" });
      expect(calls).toEqual([]);
      expect(await callLines(id)).toEqual(originalLines);
    });

    it("separação que termina bem antes da última fala da chamada não troca nada, no app e no site", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const shortWords = { text: "", words: [{ text: "Só o começo.", type: "word", start: 0, end: 11 * 60, speaker_id: "speaker_0" }] };
      const app = await meetingWithCallLines("app", "separacao-curta");
      await database.pool.query("INSERT INTO audio_chunks (meeting_id, source, at, state) VALUES ($1, 'tab', $2, 'pending')", [app.id, app.startedAt + 29 * MINUTE]);
      stubElevenLabs(shortWords);
      const appResponse = await postCallAudio(bearer(tokens.lia), app.id, app.startedAt, new Uint8Array([1, 2, 3]), "audio/flac");
      expect(appResponse.status).toBe(200);
      expect(await appResponse.json()).toEqual({ replaced: 0 });
      expect(await callLines(app.id)).toEqual(originalLines);
      const chunks = await database.pool.query<{ state: string }>("SELECT state FROM audio_chunks WHERE meeting_id = $1", [app.id]);
      expect(chunks.rows).toEqual([{ state: "pending" }]);
      const site = await meetingWithCallLines("audio", "separacao-curta-site");
      stubElevenLabs(shortWords);
      const siteResponse = await postSiteCallAudio(site.id, site.startedAt);
      expect(siteResponse.status).toBe(200);
      expect(await siteResponse.json()).toEqual({ replaced: 0 });
      expect(await callLines(site.id)).toEqual(originalLines);
    });

    it("separação que passa de agora veio de som esticado e não troca nada", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const stretchedWords = {
        text: "",
        words: [
          { text: "Devagar.", type: "word", start: 60, end: 61, speaker_id: "speaker_0" },
          { text: "Ainda.", type: "word", start: 55 * 60, end: 55 * 60 + 2, speaker_id: "speaker_1" },
        ],
      };
      const app = await meetingWithCallLines("app", "separacao-esticada");
      stubElevenLabs(stretchedWords);
      const response = await postCallAudio(bearer(tokens.lia), app.id, app.startedAt, new Uint8Array([1, 2, 3]), "audio/flac");
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ replaced: 0 });
      expect(await callLines(app.id)).toEqual(originalLines);
    });

    it("separação que cobre a chamada inteira troca as falas, no app e no site", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const fullWords = {
        text: "",
        words: [
          { text: "Começo.", type: "word", start: 60, end: 61, speaker_id: "speaker_0" },
          { text: "Fim.", type: "word", start: 23 * 60, end: 23 * 60 + 30, speaker_id: "speaker_1" },
        ],
      };
      const app = await meetingWithCallLines("app", "separacao-inteira");
      stubElevenLabs(fullWords);
      expect(await (await postCallAudio(bearer(tokens.lia), app.id, app.startedAt, new Uint8Array([1, 2, 3]), "audio/flac")).json()).toEqual({ replaced: 2 });
      expect(await callLines(app.id)).toEqual([
        { speaker: "Pessoa 1", text: "Começo." },
        { speaker: "Pessoa 2", text: "Fim." },
      ]);
      const site = await meetingWithCallLines("audio", "separacao-inteira-site");
      stubElevenLabs(fullWords);
      expect(await (await postSiteCallAudio(site.id, site.startedAt)).json()).toEqual({ replaced: 2 });
      expect((await callLines(site.id)).map((line) => line.speaker)).toEqual(["Pessoa 1", "Pessoa 2"]);
    });
  });
  describe("a voz do microfone transcrita inteira no fim", () => {
    const SECOND = 1000;

    const spoken = (sentence: string, speaker: string, startSeconds: number) =>
      sentence.split(" ").flatMap((text, index) => [
        { text, type: "word", start: startSeconds + index * 0.3, end: startSeconds + index * 0.3 + 0.25, speaker_id: speaker },
        { text: " ", type: "spacing", start: startSeconds + index * 0.3 + 0.25, end: startSeconds + index * 0.3 + 0.3, speaker_id: speaker },
      ]);

    const meetingWithPieces = async (title: string) => {
      const startedAt = Date.now() - 10 * 60 * SECOND;
      const id = await createMeeting(database.pool, { ownerId: lia.id, title, source: "app", extRoomId: `app:${title}`, now: new Date(startedAt) });
      await database.pool.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES
           ($1, 'audio:mic:1', to_timestamp(($2::bigint + 5000)::double precision / 1000), 'mic', 'Lia Moreira', 'então eu le'),
           ($1, 'audio:mic:2', to_timestamp(($2::bigint + 25000)::double precision / 1000), 'mic', 'Lia Moreira', 'vo o cartaz e a cola'),
           ($1, 'tab-1', to_timestamp(($2::bigint + 40000)::double precision / 1000), 'tab', 'Pessoa 1', 'combinado então')`,
        [id, startedAt],
      );
      await sealWrittenRows(database.pool, { meetingId: id });
      return { id, startedAt };
    };

    const linesOf = async (id: string) =>
      (await queryMeeting<{ source: string; speaker: string; text: string }>(database.pool, "SELECT source, speaker, text FROM transcript_lines WHERE meeting_id = $1 ORDER BY at", [id])).rows;

    it("troca as falas picotadas do microfone pela voz inteira, com o nome da dona, e deixa a chamada como está", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const { id, startedAt } = await meetingWithPieces("voz-inteira");
      await database.pool.query("INSERT INTO audio_chunks (meeting_id, source, at, state) VALUES ($1, 'mic', $2, 'pending')", [id, startedAt + 30 * SECOND]);
      const calls = stubElevenLabs({ text: "", words: spoken("Então eu levo o cartaz e a cola.", "speaker_0", 5) });
      const response = await postMicAudio(bearer(tokens.lia), id, startedAt);
      expect(response.status).toBe(200);
      expect(await response.json()).toEqual({ replaced: 1 });
      expect(calls[0]?.form.get("diarize")).toBe("true");
      expect(await linesOf(id)).toEqual([
        { source: "mic", speaker: "Lia Moreira", text: "Então eu levo o cartaz e a cola." },
        { source: "tab", speaker: "Pessoa 1", text: "combinado então" },
      ]);
      const chunks = await database.pool.query<{ state: string }>("SELECT state FROM audio_chunks WHERE meeting_id = $1", [id]);
      expect(chunks.rows).toEqual([{ state: "transcribed" }]);
    });

    it("tira da voz inteira o eco da chamada que vazou da caixa de som", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const startedAt = Date.now() - 5 * 60 * SECOND;
      const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Eco na voz inteira", source: "app", extRoomId: "app:eco-inteiro", now: new Date(startedAt) });
      await database.pool.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES
           ($1, 'tab-1', to_timestamp(($2::bigint + 2000)::double precision / 1000), 'tab', 'Pessoa 1', 'a feira de ciências começa na sexta às nove'),
           ($1, 'audio:mic:1', to_timestamp(($2::bigint + 9000)::double precision / 1000), 'mic', 'Lia Moreira', 'então eu levo')`,
        [id, startedAt],
      );
      await sealWrittenRows(database.pool, { meetingId: id });
      stubElevenLabs({
        text: "",
        words: [...spoken("a feira de ciências começa na sexta às nove", "speaker_1", 2.2), ...spoken("então eu levo o cartaz e a cola", "speaker_0", 9)],
      });
      expect(await (await postMicAudio(bearer(tokens.lia), id, startedAt)).json()).toEqual({ replaced: 2 });
      expect(await linesOf(id)).toEqual([
        { source: "tab", speaker: "Pessoa 1", text: "a feira de ciências começa na sexta às nove" },
        { source: "mic", speaker: "Lia Moreira", text: "então eu levo o cartaz e a cola" },
      ]);
    });

    it("voz inteira que termina bem antes da última fala do microfone, ou que passa de agora, não troca nada", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const short = await meetingWithPieces("voz-inteira-curta");
      await database.pool.query(
        "INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, 'audio:mic:3', to_timestamp(($2::bigint + 9 * 60000)::double precision / 1000), 'mic', 'Lia Moreira', 'fim')",
        [short.id, short.startedAt],
      );
      await sealWrittenRows(database.pool, { meetingId: short.id });
      stubElevenLabs({ text: "", words: spoken("Só o começo.", "speaker_0", 5) });
      expect(await (await postMicAudio(bearer(tokens.lia), short.id, short.startedAt)).json()).toEqual({ replaced: 0 });
      expect((await linesOf(short.id)).filter((line) => line.source === "mic").map((line) => line.text)).toEqual(["então eu le", "vo o cartaz e a cola", "fim"]);
      const stretched = await meetingWithPieces("voz-inteira-esticada");
      stubElevenLabs({ text: "", words: [...spoken("Devagar.", "speaker_0", 5), ...spoken("Ainda.", "speaker_0", 25 * 60)] });
      expect(await (await postMicAudio(bearer(tokens.lia), stretched.id, stretched.startedAt)).json()).toEqual({ replaced: 0 });
      expect((await linesOf(stretched.id)).filter((line) => line.source === "mic").map((line) => line.text)).toEqual(["então eu le", "vo o cartaz e a cola"]);
    });

    const roomMeeting = async (title: string) => {
      const startedAt = Date.now() - 10 * 60 * SECOND;
      const id = await createMeeting(database.pool, { ownerId: lia.id, title, source: "app", extRoomId: `app:${title}`, now: new Date(startedAt) });
      await database.pool.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES
           ($1, 'audio:mic:1', to_timestamp(($2::bigint + 5000)::double precision / 1000), 'mic', 'Lia Moreira', 'a gente começa pelo quinto'),
           ($1, 'audio:mic:2', to_timestamp(($2::bigint + 25000)::double precision / 1000), 'mic', 'Lia Moreira', 'fecho a lista até sexta')`,
        [id, startedAt],
      );
      await sealWrittenRows(database.pool, { meetingId: id });
      return { id, startedAt };
    };

    it("without call audio, each voice of the whole mic becomes an anonymous speaker for the owner to name", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const { id, startedAt } = await roomMeeting("sala-duas-vozes");
      stubElevenLabs({
        text: "",
        words: [
          ...spoken("A gente começa pelas três turmas do quinto ano.", "speaker_0", 5),
          ...spoken("Só que à tarde a professora entra de licença.", "speaker_1", 12),
          ...spoken("Eu fecho a lista de alunos até sexta.", "speaker_0", 25),
        ],
      });
      expect(await (await postMicAudio(bearer(tokens.lia), id, startedAt)).json()).toEqual({ replaced: 3 });
      expect(await linesOf(id)).toEqual([
        { source: "mic", speaker: "Pessoa 1", text: "A gente começa pelas três turmas do quinto ano." },
        { source: "mic", speaker: "Pessoa 2", text: "Só que à tarde a professora entra de licença." },
        { source: "mic", speaker: "Pessoa 1", text: "Eu fecho a lista de alunos até sexta." },
      ]);
    });

    it("without call audio, a single voice on the whole mic stays with the owner", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const { id, startedAt } = await roomMeeting("sala-uma-voz");
      stubElevenLabs({ text: "", words: [...spoken("A gente começa pelo quinto ano.", "speaker_0", 5), ...spoken("Eu fecho a lista até sexta.", "speaker_0", 25)] });
      expect(await (await postMicAudio(bearer(tokens.lia), id, startedAt)).json()).toEqual({ replaced: 2 });
      expect((await linesOf(id)).map((line) => line.speaker)).toEqual(["Lia Moreira", "Lia Moreira"]);
    });

    it("with call audio, the mic voice that talks the most stays with the owner and the others are numbered after the call voices", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const { id, startedAt } = await meetingWithPieces("chamada-duas-vozes");
      stubElevenLabs({
        text: "",
        words: [
          ...spoken("Então eu levo o cartaz e a cola.", "speaker_0", 5),
          ...spoken("E eu trago as tesouras.", "speaker_1", 12),
          ...spoken("Fechado, a gente monta na sexta de manhã.", "speaker_0", 20),
        ],
      });
      expect(await (await postMicAudio(bearer(tokens.lia), id, startedAt)).json()).toEqual({ replaced: 3 });
      expect(await linesOf(id)).toEqual([
        { source: "mic", speaker: "Lia Moreira", text: "Então eu levo o cartaz e a cola." },
        { source: "mic", speaker: "Pessoa 2", text: "E eu trago as tesouras." },
        { source: "mic", speaker: "Lia Moreira", text: "Fechado, a gente monta na sexta de manhã." },
        { source: "tab", speaker: "Pessoa 1", text: "combinado então" },
      ]);
    });

    it("with call audio, the echo of the call does not count when choosing which mic voice is the owner", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const startedAt = Date.now() - 5 * 60 * SECOND;
      const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Eco maior que a dona", source: "app", extRoomId: "app:eco-maior", now: new Date(startedAt) });
      await database.pool.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES
           ($1, 'tab-1', to_timestamp(($2::bigint + 2000)::double precision / 1000), 'tab', 'Pessoa 1', 'a feira de ciências começa na sexta às nove')`,
        [id, startedAt],
      );
      await sealWrittenRows(database.pool, { meetingId: id });
      stubElevenLabs({
        text: "",
        words: [
          ...spoken("a feira de ciências começa na sexta às nove", "speaker_1", 2.2),
          ...spoken("então eu levo o cartaz", "speaker_0", 9),
          ...spoken("eu trago as tesouras", "speaker_2", 14),
        ],
      });
      expect(await (await postMicAudio(bearer(tokens.lia), id, startedAt)).json()).toEqual({ replaced: 3 });
      expect(await linesOf(id)).toEqual([
        { source: "tab", speaker: "Pessoa 1", text: "a feira de ciências começa na sexta às nove" },
        { source: "mic", speaker: "Lia Moreira", text: "então eu levo o cartaz" },
        { source: "mic", speaker: "Pessoa 2", text: "eu trago as tesouras" },
      ]);
    });

    it("when the mic is separated before the call, the call voices are numbered after the mic voices", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const startedAt = Date.now() - 10 * 60 * SECOND;
      const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Microfone antes da chamada", source: "app", extRoomId: "app:mic-antes", now: new Date(startedAt) });
      await database.pool.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES
           ($1, 'audio:tab:1', to_timestamp(($2::bigint + 30000)::double precision / 1000), 'tab', 'Chamada', 'bom dia, pode começar')`,
        [id, startedAt],
      );
      await sealWrittenRows(database.pool, { meetingId: id });
      stubElevenLabs({ text: "", words: [...spoken("Então eu levo o cartaz e a cola.", "speaker_0", 5), ...spoken("E eu as tesouras.", "speaker_1", 12)] });
      expect(await (await postMicAudio(bearer(tokens.lia), id, startedAt)).json()).toEqual({ replaced: 2 });
      stubElevenLabs({ text: "", words: [...spoken("Bom dia.", "speaker_0", 30), ...spoken("Pode começar.", "speaker_1", 33)] });
      expect(await (await postCallAudio(bearer(tokens.lia), id, startedAt)).json()).toEqual({ replaced: 2 });
      expect(await linesOf(id)).toEqual([
        { source: "mic", speaker: "Lia Moreira", text: "Então eu levo o cartaz e a cola." },
        { source: "mic", speaker: "Pessoa 1", text: "E eu as tesouras." },
        { source: "tab", speaker: "Pessoa 2", text: "Bom dia." },
        { source: "tab", speaker: "Pessoa 3", text: "Pode começar." },
      ]);
    });

    it("conta sem ElevenLabs no servidor não manda a voz inteira", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      await savePreferences(database.pool, caio.id, { transcriber: "server" });
      const caioMeeting = await createMeeting(database.pool, { ownerId: caio.id, title: "Voz do Caio", source: "app", extRoomId: "app:voz-caio" });
      const calls = stubElevenLabs({ text: "", words: [] });
      expect((await postMicAudio(bearer(tokens.caio), caioMeeting, Date.now() - 1000)).status).toBe(400);
      expect(calls).toEqual([]);
    });

    it("depois da voz inteira, trecho novo do microfone dá 409 e não grava fala; o som do sistema continua", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const meetingId = await createMeeting(database.pool, { ownerId: lia.id, title: "Voz já inteira", source: "app", extRoomId: "app:voz-ja-inteira" });
      stubElevenLabs({ text: "", words: spoken("Oi.", "speaker_0", 0) });
      await postMicAudio(bearer(tokens.lia), meetingId, Date.now() - 5000);
      const calls = stubElevenLabs({ text: "chegou atrasado", words: [] });
      const late = await postChunk(bearer(tokens.lia), meetingId, `source=mic&at=${Date.now() - 4000}`);
      expect(late.status).toBe(409);
      expect(await late.json()).toMatchObject({ error: "mic-transcribed-whole" });
      expect(calls).toEqual([]);
      const tab = await postChunk(bearer(tokens.lia), meetingId, `source=tab&at=${Date.now() - 3000}`);
      expect(await tab.json()).toMatchObject({ status: "transcribed", text: "chegou atrasado" });
    });
  });

  describe("a nota que continua depois de parar", () => {
    const SECOND = 1000;
    const MINUTE = 60 * SECOND;

    const said = (sentence: string, speaker: string, startSeconds: number) =>
      sentence.split(" ").flatMap((text, index) => [
        { text, type: "word", start: startSeconds + index * 0.3, end: startSeconds + index * 0.3 + 0.25, speaker_id: speaker },
        { text: " ", type: "spacing", start: startSeconds + index * 0.3 + 0.25, end: startSeconds + index * 0.3 + 0.3, speaker_id: speaker },
      ]);

    const insertLine = async (meetingId: string, key: string, at: number, source: "mic" | "tab", speaker: string, text: string) => {
      await database.pool.query(
        "INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, $2, to_timestamp($3::double precision / 1000), $4, $5, $6)",
        [meetingId, key, at, source, speaker, text],
      );
      await sealWrittenRows(database.pool, { meetingId });
    };

    const continuedMeeting = async (title: string) => {
      const firstStart = Date.now() - 30 * MINUTE;
      const secondStart = Date.now() - 10 * MINUTE;
      const id = await createMeeting(database.pool, { ownerId: lia.id, title, source: "app", extRoomId: `app:${title}-1`, now: new Date(firstStart) });
      await endMeeting(database.pool, id, "stopped", new Date(firstStart + 5 * MINUTE));
      return { id, firstStart, secondStart };
    };

    const resume = async (meeting: { id: string; secondStart: number }, title: string) => {
      const continued = await continueAppMeeting(database.pool, lia.id, { meetingId: meeting.id }, `app:${title}-2`, new Date(meeting.secondStart), new Date(meeting.secondStart));
      expect(continued?.id).toBe(meeting.id);
    };

    const linesOf = async (id: string) =>
      (await queryMeeting<{ source: string; speaker: string; text: string }>(database.pool, "SELECT source, speaker, text FROM transcript_lines WHERE meeting_id = $1 ORDER BY at", [id])).rows;

    it("o trecho novo grava trechos de áudio e a voz inteira e a separação dele trocam só as falas dele, com as pessoas numeradas depois das do primeiro", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const meeting = await continuedMeeting("continua-inteira");
      await insertLine(meeting.id, "mic-inteiro-00001", meeting.firstStart + 10 * SECOND, "mic", "Lia Moreira", "Primeiro trecho.");
      await insertLine(meeting.id, "tab-pessoas-00001", meeting.firstStart + 20 * SECOND, "tab", "Pessoa 1", "Olá do primeiro.");
      await insertLine(meeting.id, "tab-pessoas-00002", meeting.firstStart + 30 * SECOND, "tab", "Pessoa 2", "Eu também.");
      await resume(meeting, "continua-inteira");
      stubElevenLabs({ text: "pedaço do microfone", words: [] });
      expect(await (await postChunk(bearer(tokens.lia), meeting.id, `source=mic&at=${meeting.secondStart + 5 * SECOND}`)).json()).toMatchObject({ status: "transcribed" });
      stubElevenLabs({ text: "pedaço da chamada", words: [] });
      expect(await (await postChunk(bearer(tokens.lia), meeting.id, `source=tab&at=${meeting.secondStart + 15 * SECOND}`)).json()).toMatchObject({ status: "transcribed" });
      stubElevenLabs({ text: "", words: said("Segundo trecho inteiro.", "speaker_0", 5) });
      expect(await (await postMicAudio(bearer(tokens.lia), meeting.id, meeting.secondStart)).json()).toEqual({ replaced: 1 });
      stubElevenLabs({ text: "", words: [...said("Voltei.", "speaker_0", 15), ...said("Eu cheguei agora.", "speaker_1", 18)] });
      expect(await (await postCallAudio(bearer(tokens.lia), meeting.id, meeting.secondStart)).json()).toEqual({ replaced: 2 });
      expect(await linesOf(meeting.id)).toEqual([
        { source: "mic", speaker: "Lia Moreira", text: "Primeiro trecho." },
        { source: "tab", speaker: "Pessoa 1", text: "Olá do primeiro." },
        { source: "tab", speaker: "Pessoa 2", text: "Eu também." },
        { source: "mic", speaker: "Lia Moreira", text: "Segundo trecho inteiro." },
        { source: "tab", speaker: "Pessoa 3", text: "Voltei." },
        { source: "tab", speaker: "Pessoa 4", text: "Eu cheguei agora." },
      ]);
    });

    it("a voz inteira do primeiro trecho que chega depois de a nota continuar troca só as falas do primeiro trecho", async () => {
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      const meeting = await continuedMeeting("continua-atrasada");
      await insertLine(meeting.id, "audio:mic:1", meeting.firstStart + 5 * SECOND, "mic", "Lia Moreira", "pedaço ve");
      await resume(meeting, "continua-atrasada");
      await insertLine(meeting.id, "audio:mic:2", meeting.secondStart + 5 * SECOND, "mic", "Lia Moreira", "pedaço novo");
      stubElevenLabs({ text: "", words: said("Pedaço velho inteiro.", "speaker_0", 5) });
      expect(await (await postMicAudio(bearer(tokens.lia), meeting.id, meeting.firstStart)).json()).toEqual({ replaced: 1 });
      expect((await linesOf(meeting.id)).map((line) => line.text)).toEqual(["Pedaço velho inteiro.", "pedaço novo"]);
      const calls = stubElevenLabs({ text: "chegou atrasado", words: [] });
      const lateFromFirst = await postChunk(bearer(tokens.lia), meeting.id, `source=mic&at=${meeting.firstStart + MINUTE}`);
      expect(lateFromFirst.status).toBe(409);
      expect(calls).toEqual([]);
      expect(await (await postChunk(bearer(tokens.lia), meeting.id, `source=mic&at=${meeting.secondStart + MINUTE}`)).json()).toMatchObject({ status: "transcribed" });
    });
  });

  it("keeps no chunk or call audio on the server for Colmeia, even with the vault on", async () => {
    const audioEnv = {
      AVEIA_COLMEIA: "on",
      COLMEIA_HOOK_URL: "https://colmeia.exemplo.com/hooks/conversations",
      COLMEIA_INBOUND_TOKEN: `colmeia-${randomBytes(24).toString("hex")}`,
      AVEIA_COLMEIA_AUDIO: "on",
      COLMEIA_VAULT_URL: "https://colmeia.exemplo.com/hooks/compliance/audio",
      COLMEIA_VAULT_FINGERPRINT: "ab12-cd34-ef56-7890-1234",
    };
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Com cofre", source: "app", extRoomId: "app:sessao-cofre" });
    const spoken = new TextEncoder().encode("audio-claro-do-microfone");
    Object.assign(process.env, audioEnv);
    try {
      const at = Date.now() - 10_000;
      expect((await postChunk(bearer(tokens.lia), id, `source=mic&at=${at}&ms=5000`, spoken)).status).toBe(200);
      process.env.ELEVENLABS_API_KEY = "chave-de-teste";
      stubElevenLabs({ text: "", words: [] });
      expect((await postCallAudio(bearer(tokens.lia), id, at, new Uint8Array([7, 8, 9]), "audio/ogg; codecs=opus")).status).toBe(200);
      const kept = await database.pool.query("SELECT 1 FROM colmeia_audio_parts WHERE meeting_id = $1 UNION ALL SELECT 1 FROM colmeia_audio_files WHERE meeting_id = $1", [id]);
      expect(kept.rowCount).toBe(0);
    } finally {
      for (const key of Object.keys(audioEnv)) delete process.env[key];
    }
  });
});
