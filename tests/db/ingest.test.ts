import { mkdtemp, readdir } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCaptionBatch } from "@/lib/captions";
import { AUTO_RETRY_MAX_ATTEMPTS, countPendingChunks, countRetryableChunks, ingestAudioChunk, pendingAudioDirectory, reprocessPendingChunks } from "@/lib/chunks";
import { handleCaptionBatch } from "@/lib/ext-captions";
import { closeStaleMeetings } from "@/lib/jobs";
import {
  createMeeting,
  endMeeting,
  listTranscriptLines,
  loadMeetingWithoutAccessCheck,
  saveGeneratedNotes,
  saveMyNotes,
  upsertCaptionLines,
} from "@/lib/meetings";
import { generateNotesForMeeting, type NotesModel } from "@/lib/notes/generate";
import { gatewayChatTranscriber, type Transcriber } from "@/lib/transcriber";
import type { User } from "@/lib/users";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

async function listFilesDeep(directory: string): Promise<string[]> {
  const entries = await readdir(directory, { recursive: true, withFileTypes: true }).catch(() => []);
  return entries.filter((entry) => entry.isFile()).map((entry) => entry.name);
}

describe.skipIf(!hasTestDatabase)("ingestão que não perde nem duplica", () => {
  let database: TestDatabase;
  let owner: User;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const inserted = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    owner = { ...inserted, defaultFolderId: null, avatarUrl: null };
  });

  afterAll(async () => {
    await database.drop();
  });

  it("reenviar o mesmo lote de legendas não duplica nem muda nada", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Teste", source: "captions" });
    const lines = [
      { key: "a", speaker: "Caio Tavares", text: "Eu começaria pela meta", seenAt: 1_760_000_000_000 },
      { key: "b", speaker: "Bruna Reis", text: "Concordo", seenAt: 1_760_000_005_000 },
    ];
    expect(await upsertCaptionLines(database.pool, meetingId, lines)).toEqual({ inserted: 2, updated: 0, unchanged: 0 });
    expect(await upsertCaptionLines(database.pool, meetingId, lines)).toEqual({ inserted: 0, updated: 0, unchanged: 2 });
    const stored = await listTranscriptLines(database.pool, meetingId);
    expect(stored.map((line) => [line.key, line.speaker, line.text])).toEqual([
      ["a", "Caio Tavares", "Eu começaria pela meta"],
      ["b", "Bruna Reis", "Concordo"],
    ]);
  });

  it("a mesma fala cresce no lugar e versão velha não encolhe", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Teste", source: "captions" });
    await upsertCaptionLines(database.pool, meetingId, [{ key: "a", speaker: "Caio", text: "Eu começaria", seenAt: 1_760_000_000_000 }]);
    await upsertCaptionLines(database.pool, meetingId, [{ key: "a", speaker: "", text: "Eu começaria pela meta por turma", seenAt: 1_760_000_009_000 }]);
    await upsertCaptionLines(database.pool, meetingId, [{ key: "a", speaker: "Caio", text: "Eu começaria pela", seenAt: 1_760_000_010_000 }]);
    const stored = await listTranscriptLines(database.pool, meetingId);
    expect(stored).toHaveLength(1);
    expect(stored[0]).toMatchObject({ speaker: "Caio", text: "Eu começaria pela meta por turma" });
    expect(new Date(stored[0]!.at).getTime()).toBe(1_760_000_000_000);
  });

  it("lotes simultâneos da mesma fala terminam com uma linha só", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Teste", source: "captions" });
    await Promise.all(
      Array.from({ length: 8 }, (_, index) =>
        upsertCaptionLines(database.pool, meetingId, [
          { key: "a", speaker: "Caio", text: "um dois três quatro cinco seis sete oito".split(" ").slice(0, index + 1).join(" "), seenAt: 1_760_000_000_000 },
        ]),
      ),
    );
    const stored = await listTranscriptLines(database.pool, meetingId);
    expect(stored).toHaveLength(1);
    expect(stored[0]?.text).toBe("um dois três quatro cinco seis sete oito");
  });

  const beat = (at: number, stopped: string[] = []) => ({
    now: new Date(at),
    baseUrl: "https://aveia.exemplo",
    onStopped: (id: string) => stopped.push(id),
  });

  it("contrato da extensão: start cria, lote funde, start repetido retoma, stop encerra", async () => {
    const stopped: string[] = [];
    const t0 = Date.UTC(2026, 9, 7, 17, 0, 0);
    const base = { captions: true, inCall: true, sentAt: t0, tab: 101, title: "Planejamento do trimestre" };

    const idle = await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 1, command: "", lines: [{ key: "x", speaker: "Caio", text: "antes de gravar", seenAt: t0 }] }, t0), beat(t0, stopped));
    expect(idle).toEqual({ recording: false, meetingId: null, startedAt: null, now: t0, url: null });

    const started = await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 2, command: "start", lines: [] }, t0), beat(t0, stopped));
    expect(started.recording).toBe(true);
    expect(started.startedAt).toBe(t0);
    expect(started.url).toBe(`https://aveia.exemplo/n/${started.meetingId}`);

    const again = await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 3, command: "start", lines: [] }, t0 + 1000), beat(t0 + 1000, stopped));
    expect(again.meetingId).toBe(started.meetingId);

    const batch = { ...base, id: 4, command: "", lines: [{ key: "k1", speaker: "Caio Tavares", text: "Eu começaria", seenAt: t0 + 2000 }] };
    await handleCaptionBatch(database.pool, owner, parseCaptionBatch(batch, t0 + 2000), beat(t0 + 2000, stopped));
    await handleCaptionBatch(database.pool, owner, parseCaptionBatch(batch, t0 + 2500), beat(t0 + 2500, stopped));
    await handleCaptionBatch(
      database.pool,
      owner,
      parseCaptionBatch({ ...base, id: 5, command: "", lines: [{ key: "k1", speaker: "Caio Tavares", text: "Eu começaria pela meta", seenAt: t0 + 4000 }] }, t0 + 4000),
      beat(t0 + 4000, stopped),
    );
    const lines = await listTranscriptLines(database.pool, started.meetingId!);
    expect(lines.map((line) => line.text)).toEqual(["Eu começaria pela meta"]);

    const live = await loadMeetingWithoutAccessCheck(database.pool, started.meetingId!);
    expect(live).toMatchObject({ state: "recording", visibility: "private", title: "Planejamento do trimestre", source: "captions" });

    const done = await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 6, command: "stop", lines: [] }, t0 + 60_000), beat(t0 + 60_000, stopped));
    expect(done).toMatchObject({ recording: false, meetingId: started.meetingId });
    expect(stopped).toEqual([started.meetingId]);
    const ended = await loadMeetingWithoutAccessCheck(database.pool, started.meetingId!);
    expect(ended).toMatchObject({ state: "summarizing", seconds: 60, endedReason: "stopped" });

    const next = await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 7, command: "start", lines: [] }, t0 + 120_000), beat(t0 + 120_000, stopped));
    expect(next.meetingId).not.toBe(started.meetingId);
    await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 8, command: "stop", lines: [] }, t0 + 121_000), beat(t0 + 121_000, stopped));
  });

  it("o stop chega num POST separado com lines vazio e não perde as falas do POST anterior", async () => {
    const stopped: string[] = [];
    const t0 = Date.UTC(2026, 9, 7, 19, 0, 0);
    const base = { captions: true, inCall: true, sentAt: t0, tab: 202, title: "Stop separado" };
    const started = await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 1, command: "start", lines: [] }, t0), beat(t0, stopped));
    await handleCaptionBatch(
      database.pool,
      owner,
      parseCaptionBatch({ ...base, id: 2, command: "", lines: [{ key: "ultima", speaker: "Bruna Reis", text: "última fala antes de parar", seenAt: t0 + 5000 }] }, t0 + 5000),
      beat(t0 + 5000, stopped),
    );
    const done = await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 3, command: "stop", lines: [] }, t0 + 6000), beat(t0 + 6000, stopped));
    expect(done).toMatchObject({ recording: false, meetingId: started.meetingId, startedAt: t0 });
    expect(stopped).toEqual([started.meetingId]);
    expect((await listTranscriptLines(database.pool, started.meetingId!)).map((line) => line.text)).toEqual(["última fala antes de parar"]);
    const repeated = await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...base, id: 3, command: "stop", lines: [] }, t0 + 7000), beat(t0 + 7000, stopped));
    expect(repeated).toMatchObject({ recording: false, meetingId: null });
    expect(stopped).toHaveLength(1);
  });

  it("o start pode vir junto com as primeiras falas e reenviar o mesmo POST não duplica", async () => {
    const t0 = Date.UTC(2026, 9, 7, 20, 0, 0);
    const body = {
      captions: true,
      inCall: true,
      sentAt: t0,
      tab: 303,
      id: 1,
      title: "Start com falas",
      command: "start",
      lines: [
        { key: "f1", speaker: "Caio Tavares", text: "já estava falando", seenAt: t0 - 3000 },
        { key: "f2", speaker: "Rafa Lima", text: "quando a rede voltou", seenAt: t0 - 1000 },
      ],
    };
    const first = await handleCaptionBatch(database.pool, owner, parseCaptionBatch(body, t0), beat(t0));
    expect(first.recording).toBe(true);
    const resent = await handleCaptionBatch(database.pool, owner, parseCaptionBatch(body, t0 + 500), beat(t0 + 500));
    expect(resent.meetingId).toBe(first.meetingId);
    expect((await listTranscriptLines(database.pool, first.meetingId!)).map((line) => line.text)).toEqual(["já estava falando", "quando a rede voltou"]);
    const total = await database.pool.query("SELECT count(*)::int AS total FROM meetings WHERE owner_id = $1 AND ext_room_id = 'tab:303'", [owner.id]);
    expect(total.rows[0].total).toBe(1);
    await handleCaptionBatch(database.pool, owner, parseCaptionBatch({ ...body, command: "stop", lines: [] }, t0 + 900), beat(t0 + 900));
  });

  it("a reunião é achada por usuário e aba: o id do corpo muda a cada lote e não importa", async () => {
    const t0 = Date.UTC(2026, 9, 7, 21, 0, 0);
    const other = await insertUser(database.pool, "bruna.reis@exemplo.com", "Bruna Reis");
    const otherUser: User = { ...other, defaultFolderId: null, avatarUrl: null };
    const send = (user: User, tab: number, id: number, command: string, lines: unknown[] = [], at = t0) =>
      handleCaptionBatch(database.pool, user, parseCaptionBatch({ captions: true, inCall: true, tab, id, title: "Mesma sala", command, lines }, at), beat(at));

    const tabA = await send(owner, 404, 1, "start");
    const sameTabOtherCounter = await send(owner, 404, 999, "", [{ key: "a", speaker: "Caio", text: "fala na aba A", seenAt: t0 }]);
    expect(sameTabOtherCounter.meetingId).toBe(tabA.meetingId);

    const tabB = await send(owner, 405, 1, "start");
    expect(tabB.meetingId).not.toBe(tabA.meetingId);
    const sameCounterOtherTab = await send(owner, 405, 999, "", [{ key: "a", speaker: "Dani", text: "fala na aba B", seenAt: t0 }]);
    expect(sameCounterOtherTab.meetingId).toBe(tabB.meetingId);

    const otherPerson = await send(otherUser, 404, 1, "start");
    expect(otherPerson.meetingId).not.toBe(tabA.meetingId);
    const strangerBatch = await send(otherUser, 405, 1, "", [{ key: "z", speaker: "X", text: "não devia entrar", seenAt: t0 }]);
    expect(strangerBatch).toMatchObject({ recording: false, meetingId: null });

    expect((await listTranscriptLines(database.pool, tabA.meetingId!)).map((line) => line.text)).toEqual(["fala na aba A"]);
    expect((await listTranscriptLines(database.pool, tabB.meetingId!)).map((line) => line.text)).toEqual(["fala na aba B"]);
    expect(await listTranscriptLines(database.pool, otherPerson.meetingId!)).toEqual([]);

    await send(owner, 404, 2, "stop", [], t0 + 1000);
    expect((await send(owner, 405, 3, "", [], t0 + 1000)).recording).toBe(true);
    await send(owner, 405, 4, "stop", [], t0 + 2000);
    await send(otherUser, 404, 2, "stop", [], t0 + 2000);
  });

  it("the extension meeting closes after 45 s without a beat, and the microphone one only after 6 h without a signal", async () => {
    const start = new Date(Date.UTC(2026, 9, 7, 9, 0, 0));
    const quiet = await createMeeting(database.pool, { ownerId: owner.id, title: "Parada", source: "captions", extRoomId: "sala-parada", now: start });
    const alive = await createMeeting(database.pool, { ownerId: owner.id, title: "Viva", source: "captions", extRoomId: "sala-viva", now: start });
    const microphone = await createMeeting(database.pool, { ownerId: owner.id, title: "Microfone", source: "audio", audioSources: ["mic"], now: start });
    const afterFortySeconds = new Date(start.getTime() + 40_000);
    await database.pool.query("UPDATE meetings SET last_beat_at = $2 WHERE id = $1", [alive, afterFortySeconds]);
    const early = await closeStaleMeetings(database.pool, afterFortySeconds);
    expect(early.closedByBeat).not.toContain(quiet);
    const sweep = await closeStaleMeetings(database.pool, new Date(start.getTime() + 50_000));
    expect(sweep.closedByBeat).toContain(quiet);
    expect(sweep.closedByBeat).not.toContain(alive);
    expect(sweep.closedByBeat).not.toContain(microphone);
    expect(await loadMeetingWithoutAccessCheck(database.pool, quiet)).toMatchObject({ state: "summarizing", endedReason: "beat-timeout" });
    const afterThreeHours = await closeStaleMeetings(database.pool, new Date(start.getTime() + 3 * 3600_000 + 1000));
    expect(afterThreeHours.closedAbandoned).not.toContain(microphone);
    const late = await closeStaleMeetings(database.pool, new Date(start.getTime() + 6 * 3600_000 + 1000));
    expect(late.closedAbandoned).toContain(microphone);
    expect(await loadMeetingWithoutAccessCheck(database.pool, microphone)).toMatchObject({ endedReason: "beat-timeout", seconds: 6 * 3600 + 1 });
  });

  it("trecho de áudio repetido não gera segunda fala, e o áudio transcrito é apagado", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "aveia-data-"));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Áudio", source: "audio", audioSources: ["mic"] });
    let calls = 0;
    const fake: Transcriber = {
      id: "fake",
      async transcribe() {
        calls += 1;
        return "fechado, piloto em cinco escolas";
      },
    };
    const chunk = { meetingId, source: "mic" as const, at: 1_760_000_030_000, audio: new Uint8Array([1, 2, 3, 4]), mime: "audio/webm", speaker: "Lia Moreira" };
    expect(await ingestAudioChunk(database.pool, chunk, fake, dataDir)).toMatchObject({ status: "transcribed", duplicate: false });
    expect(await ingestAudioChunk(database.pool, chunk, fake, dataDir)).toMatchObject({ status: "transcribed", duplicate: true });
    expect(calls).toBe(1);
    const lines = await listTranscriptLines(database.pool, meetingId);
    expect(lines.map((line) => [line.source, line.speaker, line.text])).toEqual([["mic", "Lia Moreira", "fechado, piloto em cinco escolas"]]);
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toEqual([]);
    const rows = await database.pool.query("SELECT count(*)::int AS total FROM audio_chunks WHERE meeting_id = $1", [meetingId]);
    expect(rows.rows[0].total).toBe(1);
    const tabChunk = { ...chunk, source: "tab" as const, speaker: "Som da aba" };
    const tabFake: Transcriber = { id: "fake", transcribe: async () => "pode mandar a lista das escolas" };
    expect(await ingestAudioChunk(database.pool, tabChunk, tabFake, dataDir)).toMatchObject({ duplicate: false });
    expect(await listTranscriptLines(database.pool, meetingId)).toHaveLength(2);
  });

  it("sem transcritor o trecho fica pendente em disco e é reprocessado depois", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "aveia-data-"));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Pendente", source: "audio", audioSources: ["mic"] });
    const chunk = { meetingId, source: "mic" as const, at: 1_760_000_060_000, audio: new Uint8Array([9, 9, 9]), mime: "audio/webm", speaker: "Lia Moreira" };
    expect(await ingestAudioChunk(database.pool, chunk, null, dataDir)).toEqual({ status: "pending", duplicate: false, text: null });
    expect(await ingestAudioChunk(database.pool, chunk, null, dataDir)).toEqual({ status: "pending", duplicate: true, text: null });
    expect(await countPendingChunks(database.pool, meetingId)).toBe(1);
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toEqual(["mic-1760000060000.audio"]);
    expect(await listTranscriptLines(database.pool, meetingId)).toEqual([]);

    const failing: Transcriber = { id: "quebrado", transcribe: async () => { throw new Error("fora do ar"); } };
    expect(await reprocessPendingChunks(database.pool, meetingId, failing, () => "Lia Moreira")).toEqual({ transcribed: 0, stillPending: 1 });
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toHaveLength(1);

    const working: Transcriber = { id: "ok", transcribe: async ({ audio }) => `ouvi ${audio.byteLength} bytes` };
    expect(await reprocessPendingChunks(database.pool, meetingId, working, () => "Lia Moreira")).toEqual({ transcribed: 1, stillPending: 0 });
    expect((await listTranscriptLines(database.pool, meetingId)).map((line) => line.text)).toEqual(["ouvi 3 bytes"]);
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toEqual([]);
    expect(await countPendingChunks(database.pool, meetingId)).toBe(0);
  });

  it("trecho só vai para o disco quando a transcrição falha, e volta a ser transcrito depois", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "aveia-data-"));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Transcritor caiu", source: "audio", audioSources: ["mic"] });
    let written: string[] = ["antes"];
    const watching: Transcriber = {
      id: "espia",
      async transcribe() {
        written = await listFilesDeep(pendingAudioDirectory(dataDir));
        return "deu certo de primeira";
      },
    };
    const first = { meetingId, source: "mic" as const, at: 1_760_000_800_000, audio: new Uint8Array([1, 2]), mime: "audio/webm", speaker: "Lia Moreira" };
    expect(await ingestAudioChunk(database.pool, first, watching, dataDir)).toMatchObject({ status: "transcribed" });
    expect(written).toEqual([]);

    const failing: Transcriber = { id: "quebrado", transcribe: async () => { throw new Error("fora do ar"); } };
    const second = { ...first, at: 1_760_000_830_000, audio: new Uint8Array([3, 4, 5]) };
    expect(await ingestAudioChunk(database.pool, second, failing, dataDir)).toEqual({ status: "pending", duplicate: false, text: null });
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toEqual(["mic-1760000830000.audio"]);
    expect(await ingestAudioChunk(database.pool, second, failing, dataDir)).toEqual({ status: "pending", duplicate: true, text: null });

    const working: Transcriber = { id: "ok", transcribe: async ({ audio }) => `ouvi ${audio.byteLength} bytes` };
    expect(await reprocessPendingChunks(database.pool, meetingId, working, () => "Lia Moreira")).toEqual({ transcribed: 1, stillPending: 0 });
    expect((await listTranscriptLines(database.pool, meetingId)).map((line) => line.text)).toEqual(["deu certo de primeira", "ouvi 3 bytes"]);
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toEqual([]);
  });

  it("gravação por áudio pendente é reprocessada antes do resumo, e sem fala diz isso em vez de falhar o resumo", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "aveia-data-"));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Gravada sem transcritor", source: "audio", audioSources: ["mic"] });
    const base = 1_760_000_100_000;
    for (let index = 0; index < 6; index += 1) {
      const chunk = { meetingId, source: "mic" as const, at: base + index * 30_000, audio: new Uint8Array([index + 1]), mime: "audio/ogg;codecs=opus", speaker: "Lia Moreira" };
      expect(await ingestAudioChunk(database.pool, chunk, null, dataDir)).toMatchObject({ status: "pending" });
    }
    await endMeeting(database.pool, meetingId, "stopped");
    const notes: NotesModel = { id: "fake-model", generate: async () => ({ summary: "Falaram do piloto.", sections: [] }) };

    expect(await generateNotesForMeeting(database.pool, meetingId, { model: notes })).toEqual({ ok: false, failure: "audio-pending" });
    expect(await countRetryableChunks(database.pool, meetingId)).toBe(6);

    const offline = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: async () => new Response("fora do ar", { status: 503 }) });
    expect(await reprocessPendingChunks(database.pool, meetingId, offline, () => "Lia Moreira")).toEqual({ transcribed: 0, stillPending: 6 });
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toHaveLength(6);
    const failed = await database.pool.query<{ attempts: number; error: string }>("SELECT attempts, error FROM audio_chunks WHERE meeting_id = $1", [meetingId]);
    expect(failed.rows.every((row) => row.attempts === 1 && row.error.includes("503"))).toBe(true);
    expect(await countRetryableChunks(database.pool, meetingId)).toBe(6);
    expect(await countRetryableChunks(database.pool, meetingId, 1)).toBe(0);
    expect(AUTO_RETRY_MAX_ATTEMPTS).toBeGreaterThan(1);

    let running = 0;
    let peak = 0;
    const silent = gatewayChatTranscriber({
      apiKey: "k",
      model: "m",
      fetchImpl: async () => {
        running += 1;
        peak = Math.max(peak, running);
        await new Promise((resolve) => setTimeout(resolve, 20));
        running -= 1;
        return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "[sem fala]" } }] }), { status: 200 });
      },
    });
    expect(await reprocessPendingChunks(database.pool, meetingId, silent, () => "Lia Moreira")).toEqual({ transcribed: 6, stillPending: 0 });
    expect(peak).toBeGreaterThan(1);
    expect(peak).toBeLessThanOrEqual(4);
    expect(await listTranscriptLines(database.pool, meetingId)).toEqual([]);
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toEqual([]);
    expect(await generateNotesForMeeting(database.pool, meetingId, { model: notes })).toEqual({ ok: false, failure: "no-speech" });
    const state = await database.pool.query("SELECT state, summary_error FROM meetings WHERE id = $1", [meetingId]);
    expect(state.rows[0]).toEqual({ state: "summary-failed", summary_error: "no-speech" });
  });

  it("trecho pendente de produção vira texto e resumo quando o transcritor passa a existir", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "aveia-data-"));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Recuperada", source: "audio", audioSources: ["mic", "tab"] });
    const base = 1_760_000_400_000;
    await ingestAudioChunk(database.pool, { meetingId, source: "mic", at: base, audio: new Uint8Array([1, 2]), mime: "audio/webm;codecs=opus", speaker: "Lia Moreira" }, null, dataDir);
    await ingestAudioChunk(database.pool, { meetingId, source: "tab", at: base + 30_000, audio: new Uint8Array([3]), mime: "audio/webm;codecs=opus", speaker: "Som da aba" }, null, dataDir);
    await endMeeting(database.pool, meetingId, "stopped");
    const working = gatewayChatTranscriber({
      apiKey: "k",
      model: "m",
      fetchImpl: async (_url, init) => {
        const body = JSON.parse(init.body as string) as { messages: { content: { file?: { data: string } }[] }[] };
        const bytes = Buffer.from(body.messages[0]?.content[1]?.file?.data ?? "", "base64").byteLength;
        return new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: `ouvi ${bytes} bytes` } }] }), { status: 200 });
      },
    });
    expect(await reprocessPendingChunks(database.pool, meetingId, working, (source) => (source === "mic" ? "Lia Moreira" : "Som da aba"))).toEqual({ transcribed: 2, stillPending: 0 });
    expect((await listTranscriptLines(database.pool, meetingId)).map((line) => [line.speaker, line.text])).toEqual([
      ["Lia Moreira", "ouvi 2 bytes"],
      ["Som da aba", "ouvi 1 bytes"],
    ]);
    const notes: NotesModel = { id: "fake-model", generate: async () => ({ summary: "Falaram do piloto.", sections: [] }) };
    expect((await generateNotesForMeeting(database.pool, meetingId, { model: notes })).ok).toBe(true);
    expect(await countRetryableChunks(database.pool, meetingId)).toBe(0);
  });

  it("a duração que o navegador manda chega ao transcritor e segura fala inventada em trecho mudo", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "aveia-data-"));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Mudo", source: "audio", audioSources: ["mic"] });
    const seen: (number | undefined)[] = [];
    const spy: Transcriber = { id: "espia", transcribe: async ({ durationMs }) => { seen.push(durationMs); return ""; } };
    await ingestAudioChunk(database.pool, { meetingId, source: "mic", at: 1_760_000_700_000, audio: new Uint8Array(10), mime: "audio/ogg", speaker: "Lia Moreira", durationMs: 30_000 }, spy, dataDir);
    expect(seen).toEqual([30_000]);
    const inventing = gatewayChatTranscriber({
      apiKey: "k",
      model: "m",
      fetchImpl: async () => new Response(JSON.stringify({ choices: [{ finish_reason: "stop", message: { content: "e aí, tudo bem?" } }] }), { status: 200 }),
    });
    const outcome = await ingestAudioChunk(
      database.pool,
      { meetingId, source: "mic", at: 1_760_000_730_000, audio: new Uint8Array(1301), mime: "audio/ogg;codecs=opus", speaker: "Lia Moreira", durationMs: 5000 },
      inventing,
      dataDir,
    );
    expect(outcome).toMatchObject({ status: "transcribed", text: "" });
    expect(await listTranscriptLines(database.pool, meetingId)).toEqual([]);
    expect(await listFilesDeep(pendingAudioDirectory(dataDir))).toEqual([]);
  });

  it("toda mudança de nota guarda a versão anterior", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Versões", source: "captions" });
    await saveMyNotes(database.pool, meetingId, "primeira anotação");
    await saveMyNotes(database.pool, meetingId, "segunda anotação");
    await saveMyNotes(database.pool, meetingId, "segunda anotação");
    await saveGeneratedNotes(database.pool, meetingId, { summary: "v1", sections: [], templateName: "t", model: "m" }, null);
    await saveGeneratedNotes(database.pool, meetingId, { summary: "v2", sections: [], templateName: "t", model: "m" }, null);
    const versions = await queryMeeting(database.pool, "SELECT my_notes, generated FROM note_versions WHERE meeting_id = $1 ORDER BY id", [meetingId]);
    expect(versions.rows.map((row) => ({ my_notes: row.my_notes, summary: row.generated?.summary ?? null }))).toEqual([
      { my_notes: "", summary: null },
      { my_notes: "primeira anotação", summary: null },
      { my_notes: "segunda anotação", summary: null },
      { my_notes: "segunda anotação", summary: "v1" },
    ]);
  });

  it("o banco recusa apagar reunião que tem transcrição", async () => {
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Protegida", source: "captions" });
    await upsertCaptionLines(database.pool, meetingId, [{ key: "a", speaker: "Caio", text: "oi", seenAt: 1_760_000_000_000 }]);
    await expect(database.pool.query("DELETE FROM meetings WHERE id = $1", [meetingId])).rejects.toThrow(/foreign key/);
  });
});
