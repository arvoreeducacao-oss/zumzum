import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { parseCaptionBatch } from "@/lib/captions";
import { handleCaptionBatch } from "@/lib/ext-captions";
import { closeStaleMeetings } from "@/lib/jobs";
import { createMeeting, moveMeetingToTrash } from "@/lib/meetings";
import { generateNotesForMeeting } from "@/lib/notes/generate";
import type { User } from "@/lib/users";
import { openRowsByMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;

describe.skipIf(!hasTestDatabase)("quem para e volta a gravar continua na mesma nota", () => {
  let database: TestDatabase;
  let lia: User;
  let caio: User;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    lia = { ...(await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira")), defaultFolderId: null, avatarUrl: null };
    caio = { ...(await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares")), defaultFolderId: null, avatarUrl: null };
  });

  afterAll(async () => {
    await database.drop();
  });

  async function send(session: string, title: string, command: "start" | "stop", at: number, continueMeetingId?: string, owner: User = lia) {
    const body = { captions: true, inCall: true, sentAt: at, tab: session, title, id: command === "start" ? 1 : 2, command, lines: [] };
    const options = { now: new Date(at), baseUrl: "https://aveia.exemplo", source: "app" as const, onStopped: () => {}, continueMeetingId };
    return handleCaptionBatch(database.pool, owner, { ...parseCaptionBatch(body, at), tabKey: `app:${session}` }, options);
  }

  async function start(session: string, title: string, at: number, continueMeetingId?: string): Promise<string> {
    return (await send(session, title, "start", at, continueMeetingId)).meetingId!;
  }

  async function record(session: string, title: string, at: number, stoppedAt: number): Promise<string> {
    const meetingId = await start(session, title, at);
    await send(session, title, "stop", stoppedAt);
    return meetingId;
  }

  async function ready(meetingId: string) {
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = $1", [meetingId]);
  }

  async function resumesOf(meetingId: string): Promise<number[]> {
    const result = await database.pool.query<{ resumed_at: Date[] }>("SELECT resumed_at FROM meetings WHERE id = $1", [meetingId]);
    return (result.rows[0]?.resumed_at ?? []).map((at) => at.getTime());
  }

  async function rowOf(meetingId: string) {
    const result = await database.pool.query<{ state: string; seconds: number; ended_at: Date | null; summary_error: string | null; ext_room_id: string }>(
      "SELECT state, seconds, ended_at, summary_error, ext_room_id FROM meetings WHERE id = $1",
      [meetingId],
    );
    return result.rows[0];
  }

  it("voltar a gravar a mesma reunião da agenda em até 10 minutos continua a mesma nota e soma só o tempo gravado", async () => {
    const t0 = Date.UTC(2026, 10, 5, 11, 59, 12);
    const first = await record("primeira", "Kickoff", t0, t0 + 38 * SECOND);
    expect(await generateNotesForMeeting(database.pool, first, { model: null })).toEqual({ ok: false, failure: "no-speech" });
    const again = await send("segunda", "Kickoff", "start", t0 + 58 * SECOND);
    expect(again).toMatchObject({ recording: true, meetingId: first, startedAt: t0 + 20 * SECOND });
    expect(await rowOf(first)).toMatchObject({ state: "recording", seconds: 38, ended_at: null, summary_error: null, ext_room_id: "app:segunda" });
    expect(await resumesOf(first)).toEqual([]);
    await send("segunda", "Kickoff", "stop", t0 + 118 * SECOND);
    expect(await rowOf(first)).toMatchObject({ state: "summarizing", seconds: 98 });
    const notes = await openRowsByMeeting(database.pool, (await database.pool.query("SELECT id AS meeting_id, title FROM meetings WHERE owner_id = $1", [lia.id])).rows);
    expect(notes.filter((row) => row.title === "Kickoff")).toHaveLength(1);
  });

  it("o lote atrasado da gravação anterior não para a nota que continuou", async () => {
    const t0 = Date.UTC(2026, 10, 5, 13, 0, 0);
    const first = await record("velha", "Retro", t0, t0 + MINUTE);
    await start("nova", "Retro", t0 + 2 * MINUTE);
    expect(await send("velha", "Retro", "stop", t0 + 2 * MINUTE + 5 * SECOND)).toMatchObject({ recording: false, meetingId: null });
    expect(await rowOf(first)).toMatchObject({ state: "recording", ext_room_id: "app:nova" });
  });

  it("depois de 10 minutos, sem título de agenda, com outro título ou com a nota na lixeira, começa outra nota", async () => {
    const t0 = Date.UTC(2026, 10, 5, 14, 0, 0);
    const tooLate = await record("tarde", "Planejamento", t0, t0 + MINUTE);
    expect(await start("tarde-volta", "Planejamento", t0 + 12 * MINUTE)).not.toBe(tooLate);
    const untitled = await record("sem-titulo", "", t0, t0 + MINUTE);
    expect(await start("sem-titulo-volta", "", t0 + MINUTE + 10 * SECOND)).not.toBe(untitled);
    const other = await record("outra", "1:1 com a Ana", t0 + 2 * MINUTE, t0 + 3 * MINUTE);
    expect(await start("outra-volta", "1:1 com o Beto", t0 + 3 * MINUTE + 10 * SECOND)).not.toBe(other);
    const trashed = await record("lixo", "Daily", t0 + 4 * MINUTE, t0 + 5 * MINUTE);
    await moveMeetingToTrash(database.pool, trashed);
    expect(await start("lixo-volta", "Daily", t0 + 6 * MINUTE)).not.toBe(trashed);
  });

  it("o botão Continuar reabre a nota do app da própria pessoa mesmo horas depois", async () => {
    const t0 = Date.UTC(2026, 10, 13, 11, 0, 0);
    const earlier = await record("manha", "Conversa com a escola", t0, t0 + 30 * MINUTE);
    await ready(earlier);
    const resumed = await send("tarde", "Conversa com a escola", "start", t0 + 5 * HOUR, earlier);
    expect(resumed).toMatchObject({ recording: true, meetingId: earlier, startedAt: t0 + 5 * HOUR - 30 * MINUTE, meetingStartedAt: t0 });
    expect(await resumesOf(earlier)).toEqual([t0 + 5 * HOUR]);
    await send("tarde", "Conversa com a escola", "stop", t0 + 5 * HOUR + 10 * MINUTE);
    expect(await rowOf(earlier)).toMatchObject({ seconds: 40 * 60 });
  });

  it("the button reopens a long note and refuses, with a reason, one from another person, the trash or another source", async () => {
    const t0 = Date.UTC(2026, 10, 5, 16, 0, 0);
    const caioMeeting = (await send("do-caio", "Do Caio", "start", t0, undefined, caio)).meetingId!;
    await send("do-caio", "Do Caio", "stop", t0 + MINUTE, undefined, caio);
    await ready(caioMeeting);
    const trashed = await record("lixeira", "Na lixeira", t0, t0 + MINUTE);
    await moveMeetingToTrash(database.pool, trashed);
    const fromMeet = await createMeeting(database.pool, { ownerId: lia.id, title: "Pelo Meet", source: "captions", now: new Date(t0) });
    await database.pool.query("UPDATE meetings SET state = 'ready', ended_at = $2 WHERE id = $1", [fromMeet, new Date(t0 + MINUTE)]);
    const long = await record("longa-maratona", "Maratona", t0, t0 + MINUTE);
    await database.pool.query("UPDATE meetings SET seconds = $2, state = 'ready' WHERE id = $1", [long, 5 * 60 * 60]);
    const before = Number((await database.pool.query<{ count: string }>("SELECT count(*) FROM meetings")).rows[0]?.count);
    await expect(start("recusa-caio", "Outra coisa", t0 + 2 * MINUTE, caioMeeting)).rejects.toMatchObject({ status: 403, code: "continue-not-owner" });
    await expect(start("recusa-lixeira", "Outra coisa", t0 + 2 * MINUTE, trashed)).rejects.toMatchObject({ status: 409, code: "continue-trashed" });
    await expect(start("recusa-meet", "Outra coisa", t0 + 2 * MINUTE, fromMeet)).rejects.toMatchObject({ status: 409, code: "continue-not-app" });
    await expect(start("recusa-sumiu", "Outra coisa", t0 + 2 * MINUTE, "m_nao_existe")).rejects.toMatchObject({ status: 404, code: "continue-not-found" });
    expect(Number((await database.pool.query<{ count: string }>("SELECT count(*) FROM meetings")).rows[0]?.count)).toBe(before);
    expect(await start("volta-maratona", "Maratona", t0 + 2 * MINUTE, long)).toBe(long);
    expect(await rowOf(caioMeeting)).toMatchObject({ state: "ready" });
    await send("volta-maratona", "Maratona", "stop", t0 + 3 * MINUTE);
  });

  it("continues only a meeting of the same day in the America/Sao_Paulo time zone, counted from its start", async () => {
    const lateEvening = Date.UTC(2026, 10, 9, 1, 0, 0);
    const evening = await record("noite", "Fechamento", lateEvening, lateEvening + 20 * MINUTE);
    await ready(evening);
    await expect(start("noite-volta", "Fechamento", Date.UTC(2026, 10, 9, 3, 5, 0), evening)).rejects.toMatchObject({ status: 409, code: "continue-other-day" });
    expect(await rowOf(evening)).toMatchObject({ state: "ready" });
    const morning = Date.UTC(2026, 10, 9, 12, 0, 0);
    const sameDay = await record("manha-sp", "Planejamento", morning, morning + 20 * MINUTE);
    await ready(sameDay);
    expect(await start("madrugada-utc", "Planejamento", Date.UTC(2026, 10, 10, 2, 30, 0), sameDay)).toBe(sameDay);
    await send("madrugada-utc", "Planejamento", "stop", Date.UTC(2026, 10, 10, 2, 40, 0));
  });

  it("refuses a meeting that is still recording or joined to another one, and an open one keeps taking late audio", async () => {
    const t0 = Date.UTC(2026, 10, 11, 13, 0, 0);
    const live = await start("ao-vivo", "Ao vivo", t0);
    await expect(start("ao-vivo-de-novo", "Ao vivo", t0 + MINUTE, live)).rejects.toMatchObject({ status: 409, code: "continue-recording" });
    await send("ao-vivo", "Ao vivo", "stop", t0 + 2 * MINUTE);
    expect(await start("ainda-escrevendo", "Ao vivo", t0 + 3 * MINUTE, live)).toBe(live);
    await send("ainda-escrevendo", "Ao vivo", "stop", t0 + 4 * MINUTE);
    const holder = await record("dona-da-chamada", "Chamada com a escola", t0, t0 + 5 * MINUTE);
    const joined = await record("juntada", "Chamada da Lia", t0, t0 + 5 * MINUTE);
    expect(joined).not.toBe(holder);
    await database.pool.query("UPDATE meetings SET state = 'ready', merged_into = $2, deleted_at = now() WHERE id = $1", [joined, holder]);
    await expect(start("juntada-volta", "Chamada", t0 + 10 * MINUTE, joined)).rejects.toMatchObject({ status: 409, code: "continue-merged" });
    expect(await resumesOf(joined)).toEqual([]);
  });

  it("refuses while the owner records another meeting, and marks each time a meeting was resumed", async () => {
    const t0 = Date.UTC(2026, 10, 12, 13, 0, 0);
    const first = await record("primeira-do-dia", "Revisão", t0, t0 + 10 * MINUTE);
    await ready(first);
    await start("outra-em-andamento", "Outra reunião", t0 + 20 * MINUTE);
    await expect(start("volta-ocupada", "Revisão", t0 + 21 * MINUTE, first)).rejects.toMatchObject({ status: 409, code: "recording-busy" });
    await send("outra-em-andamento", "Outra reunião", "stop", t0 + 30 * MINUTE);
    expect(await start("volta-1", "Revisão", t0 + 40 * MINUTE, first)).toBe(first);
    await send("volta-1", "Revisão", "stop", t0 + 50 * MINUTE);
    await ready(first);
    expect(await start("volta-2", "Revisão", t0 + 2 * HOUR, first)).toBe(first);
    await send("volta-2", "Revisão", "stop", t0 + 2 * HOUR + 5 * MINUTE);
    expect(await resumesOf(first)).toEqual([t0 + 40 * MINUTE, t0 + 2 * HOUR]);
    expect(await rowOf(first)).toMatchObject({ seconds: 10 * 60 + 10 * 60 + 5 * 60 });
  });

  it("a continued note never closes for its length, only after six hours without a signal", async () => {
    const t0 = Date.UTC(2026, 10, 6, 8, 0, 0);
    const longOne = await record("longa", "Oficina", t0, t0 + 2 * HOUR + 50 * MINUTE);
    await ready(longOne);
    await start("longa-volta", "Oficina", t0 + 5 * HOUR, longOne);
    expect((await closeStaleMeetings(database.pool, new Date(t0 + 5 * HOUR + 11 * MINUTE))).closedAbandoned).not.toContain(longOne);
    expect((await closeStaleMeetings(database.pool, new Date(t0 + 11 * HOUR + 1 * MINUTE))).closedAbandoned).toContain(longOne);
    expect(await rowOf(longOne)).toMatchObject({ seconds: 2 * 60 * 60 + 50 * 60 + 6 * 60 * 60 + 60 });
  });
});
