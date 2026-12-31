import { mkdtemp } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { parseCaptionBatch } from "@/lib/captions";
import { finishAppRecording } from "@/lib/capture";
import { ingestAudioChunk } from "@/lib/chunks";
import { LIMITS } from "@/lib/config";
import { handleCaptionBatch } from "@/lib/ext-captions";
import { closeStaleMeetings, sweepAndSummarize } from "@/lib/jobs";
import { claimAppAudioDone, createMeeting, endMeeting, isReceivingAppAudio, loadMeetingWithoutAccessCheck, markAudioArrived } from "@/lib/meetings";
import type { NotesModel } from "@/lib/notes/generate";
import { isSummaryRunningHere } from "@/lib/summary-runs";
import type { User } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

describe.skipIf(!hasTestDatabase)("o app para a gravação na hora e manda o resto do áudio depois", () => {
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

  async function recordAndStop(session: string, t0: number, stop: Record<string, unknown>, source: "app" | "captions" = "app") {
    const stopped: string[] = [];
    const options = (at: number) => ({ now: new Date(at), baseUrl: "https://aveia.exemplo", source, onStopped: (id: string) => stopped.push(id) });
    const base = { captions: true, inCall: true, sentAt: t0, tab: session, title: "Daily" };
    const started = await handleCaptionBatch(database.pool, owner, { ...parseCaptionBatch({ ...base, id: 1, command: "start", lines: [] }, t0), tabKey: `app:${session}` }, options(t0));
    const done = await handleCaptionBatch(database.pool, owner, { ...parseCaptionBatch({ ...base, id: 2, command: "stop", lines: [], ...stop }, t0 + 60_000), tabKey: `app:${session}` }, options(t0 + 60_000));
    return { meetingId: started.meetingId!, done, stopped };
  }

  it("o stop com áudio a caminho encerra a reunião agora e segura o resumo", async () => {
    const { meetingId, done, stopped } = await recordAndStop("sessao-a", Date.UTC(2026, 10, 4, 13, 0, 0), { audioFollows: true });
    expect(done).toMatchObject({ recording: false, meetingId, audioFollows: true });
    expect(stopped).toEqual([]);
    const meeting = await loadMeetingWithoutAccessCheck(database.pool, meetingId);
    expect(meeting).toMatchObject({ state: "summarizing", endedReason: "receiving-app-audio", seconds: 60 });
    expect(isReceivingAppAudio(meeting!)).toBe(true);
  });

  it("o fim do envio libera o resumo uma vez só", async () => {
    const { meetingId } = await recordAndStop("sessao-b", Date.UTC(2026, 10, 4, 14, 0, 0), { audioFollows: true });
    expect(await claimAppAudioDone(database.pool, meetingId)).toBe(true);
    expect(await claimAppAudioDone(database.pool, meetingId)).toBe(false);
    const meeting = await loadMeetingWithoutAccessCheck(database.pool, meetingId);
    expect(meeting).toMatchObject({ state: "summarizing", endedReason: "stopped" });
    expect(isReceivingAppAudio(meeting!)).toBe(false);
  });

  it("a recording that stopped by silence keeps the reason after the audio arrives and still gets its notes", async () => {
    const { meetingId } = await recordAndStop("sessao-muda", Date.UTC(2026, 10, 4, 14, 30, 0), { audioFollows: true });
    expect(await claimAppAudioDone(database.pool, meetingId, "inactivity")).toBe(true);
    const summarized: string[] = [];
    expect(await finishAppRecording(database.pool, meetingId, (id) => summarized.push(id))).toMatchObject({ kind: "alone" });
    expect(summarized).toEqual([meetingId]);
    expect(await loadMeetingWithoutAccessCheck(database.pool, meetingId)).toMatchObject({ state: "summarizing", endedReason: "inactivity" });
  });

  it("o stop de sempre continua resumindo na hora", async () => {
    const { meetingId, done, stopped } = await recordAndStop("sessao-c", Date.UTC(2026, 10, 4, 15, 0, 0), {});
    expect(done).toMatchObject({ audioFollows: false });
    expect(stopped).toEqual([meetingId]);
    expect(await claimAppAudioDone(database.pool, meetingId)).toBe(false);
  });

  it("a extensão não segura o resumo mesmo se pedir", async () => {
    const { meetingId, stopped } = await recordAndStop("sessao-d", Date.UTC(2026, 10, 4, 16, 0, 0), { audioFollows: true }, "captions");
    expect(stopped).toEqual([meetingId]);
    expect(await loadMeetingWithoutAccessCheck(database.pool, meetingId)).toMatchObject({ endedReason: "stopped" });
  });

  it("áudio que chega mantém a espera viva, e app que some vira resumo depois do prazo", async () => {
    const { meetingId } = await recordAndStop("sessao-e", Date.UTC(2026, 10, 4, 17, 0, 0), { audioFollows: true });
    const arrived = Date.now();
    await markAudioArrived(database.pool, meetingId);
    const pastSummaryTimeout = await closeStaleMeetings(database.pool, new Date(arrived + (LIMITS.summarizingTimeoutSeconds + 60) * 1000));
    expect(pastSummaryTimeout.unstuck).not.toContain(meetingId);
    expect(pastSummaryTimeout.appAudioGaveUp).not.toContain(meetingId);
    const pastAudioTimeout = await closeStaleMeetings(database.pool, new Date(arrived + (LIMITS.appAudioTimeoutSeconds + 60) * 1000));
    expect(pastAudioTimeout.appAudioGaveUp).toContain(meetingId);
    expect(pastAudioTimeout.unstuck).not.toContain(meetingId);
    expect(await loadMeetingWithoutAccessCheck(database.pool, meetingId)).toMatchObject({ state: "summarizing", endedReason: "stopped" });
  });

  it("an app recording keeps going past three hours while audio arrives", async () => {
    const start = new Date(Date.UTC(2026, 11, 2, 13, 0, 0));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Retrospectiva", source: "app", extRoomId: "app:sessao-longa", now: start });
    const fourHoursLater = start.getTime() + 4 * 60 * 60 * 1000;
    await database.pool.query("UPDATE meetings SET last_beat_at = $2 WHERE id = $1", [meetingId, new Date(fourHoursLater)]);

    const sweep = await closeStaleMeetings(database.pool, new Date(fourHoursLater + 60_000));

    expect(sweep.closedAbandoned).not.toContain(meetingId);
    expect(await loadMeetingWithoutAccessCheck(database.pool, meetingId)).toMatchObject({ state: "recording" });
  });

  it("an abandoned recording that gets audio before the close stays open", async () => {
    const start = new Date(Date.UTC(2026, 11, 3, 13, 0, 0));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Voltou", source: "app", extRoomId: "app:sessao-voltou", now: start });
    const idleBefore = new Date(start.getTime() + 60_000);
    await database.pool.query("UPDATE meetings SET last_beat_at = $2 WHERE id = $1", [meetingId, new Date(start.getTime() + 2 * 60_000)]);

    expect(await endMeeting(database.pool, meetingId, "beat-timeout", new Date(start.getTime() + 3 * 60_000), { idleBefore })).toBe(false);
    expect(await loadMeetingWithoutAccessCheck(database.pool, meetingId)).toMatchObject({ state: "recording" });
  });

  it("an app recording that stopped sending anything for six hours is closed and its stored audio is transcribed before the notes", async () => {
    const dataDir = await mkdtemp(path.join(os.tmpdir(), "aveia-data-"));
    const start = new Date(Date.UTC(2026, 11, 1, 13, 0, 0));
    const meetingId = await createMeeting(database.pool, { ownerId: owner.id, title: "Daily", source: "app", extRoomId: "app:sessao-sem-parar", now: start });
    const chunk = { meetingId, source: "mic" as const, at: start.getTime() + 5_000, audio: new Uint8Array([1, 2, 3]), mime: "audio/wav", speaker: "Lia Moreira" };
    expect(await ingestAudioChunk(database.pool, chunk, null, dataDir)).toMatchObject({ status: "pending" });
    const notes: NotesModel = { id: "fake-model", generate: async () => ({ summary: "Falaram do piloto.", sections: [] }) };

    const sweep = await sweepAndSummarize(database.pool, new Date(start.getTime() + (LIMITS.abandonedRecordingSeconds + 1) * 1000), notes);

    expect(sweep.closedAbandoned).toContain(meetingId);
    expect(isSummaryRunningHere(meetingId)).toBe(true);
    await vi.waitFor(() => expect(isSummaryRunningHere(meetingId)).toBe(false), { timeout: 10_000 });
    expect(await loadMeetingWithoutAccessCheck(database.pool, meetingId)).toMatchObject({ endedReason: "beat-timeout" });
  });
});
