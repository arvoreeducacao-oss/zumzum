import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { finishAppRecording } from "@/lib/capture";
import { noteParticipants } from "@/lib/meeting-participants";
import { createMeeting, endMeeting } from "@/lib/meetings";
import { CAPTURE_SILENCE_SECONDS, releaseAbandonedSealedCaptures, ABANDONED_WAIT_SECONDS } from "@/lib/sealed-capture";
import { createDeviceToken } from "@/lib/users";
import { sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string; token: string };
type Step = { step: string; siblings?: { meetingId: string; email: string; keyVersion: number }[]; delivery?: Record<string, unknown> };

const BASE = "http://aveia.test";
const ROOM = "sal-cifr-ada";

const sealedText = () => `e2e:v1:${randomBytes(96).toString("base64url")}`;
const bytes = (size: number) => randomBytes(size).toString("base64url");

describe.skipIf(!hasTestDatabase)("uma captura por chamada nas gravações cifradas", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let bia: Person;
  const previousEnv = { ...process.env };

  const person = async (email: string, name: string): Promise<Person> => {
    const user = await insertUser(database.pool, email, name);
    const token = (await createDeviceToken(database.pool, user.id, `Mac de ${name}`, "app")).token;
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [user.id, randomBytes(64), randomBytes(64)]);
    return { ...user, token };
  };

  const capture = async (who: Person, id: string, body: Record<string, unknown> = {}) => {
    const { POST } = await import("@/app/api/app/e2e/meetings/[id]/capture/route");
    const response = await POST(
      new Request(`${BASE}/api/app/e2e/meetings/${id}/capture`, { method: "POST", headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" }, body: JSON.stringify({ ownMeeting: true, ...body }) }),
      { params: Promise.resolve({ id }) },
    );
    return { status: response.status, body: (await response.json()) as Step & { error?: string } };
  };

  const deliver = async (who: Person, chosenId: string, body: Record<string, unknown>) => {
    const { PUT } = await import("@/app/api/app/e2e/meetings/[id]/capture/deliveries/route");
    const response = await PUT(
      new Request(`${BASE}/api/app/e2e/meetings/${chosenId}/capture/deliveries`, { method: "PUT", headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ id: chosenId }) },
    );
    return { status: response.status, body: (await response.json()) as { error?: string; meetingId?: string } };
  };

  const pending = async (who: Person) => {
    const { GET } = await import("@/app/api/app/e2e/captures/route");
    const response = await GET(new Request(`${BASE}/api/app/e2e/captures`, { headers: { authorization: `Bearer ${who.token}` } }), { params: Promise.resolve({}) });
    return (await response.json()) as { deliveries: { meetingId: string; fromEmail: string }[] };
  };

  const row = async (id: string) =>
    (await database.pool.query<{ state: string; ended_reason: string | null; capture_of: string | null }>("SELECT state, ended_reason, capture_of FROM meetings WHERE id = $1", [id])).rows[0]!;

  const inRoom = async (who: Person, from: Date, minutes = 60) => {
    await database.pool.query(
      `INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, participant_id, started_at, ended_at)
       VALUES ($1, $2, $3, 'Alguém', '', $4, $5)`,
      [who.id, `${who.id}-${from.getTime()}`, ROOM, from, new Date(from.getTime() + minutes * 60_000)],
    );
    await sealWrittenRows(database.pool, { userId: who.id });
  };

  const recording = async (who: Person, startedAt: Date, sealed = true) => {
    const id = await createMeeting(database.pool, { ownerId: who.id, title: "", source: "app", extRoomId: `app:${randomBytes(6).toString("hex")}`, now: startedAt });
    if (sealed) await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [id]);
    await database.pool.query("UPDATE meetings SET last_beat_at = now() WHERE id = $1", [id]);
    return id;
  };

  const stop = (id: string, at: Date = new Date()) => endMeeting(database.pool, id, "receiving-app-audio", at);

  const delivery = (meetingId: string, keyVersion = 1) => ({ meetingId, keyVersion, wrap: bytes(80), sealed: sealedText(), signature: bytes(64) });

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_LIVE_TRANSCRIPTION;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await person("lia.moreira@exemplo.com", "Lia Moreira");
    caio = await person("caio.tavares@exemplo.com", "Caio Tavares");
    bia = await person("bia.nunes@exemplo.com", "Bia Nunes");
  });

  beforeEach(async () => {
    process.env.AVEIA_E2E = "on";
    await database.pool.query("DELETE FROM speaker_turns");
    await database.pool.query("UPDATE meetings SET deleted_at = now() WHERE deleted_at IS NULL");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("espera quem ainda está na chamada e escolhe a gravação mais longa com o som da chamada", async () => {
    const now = Date.now();
    await inRoom(lia, new Date(now - 50 * 60_000));
    await inRoom(caio, new Date(now - 50 * 60_000));
    const liaId = await recording(lia, new Date(now - 45 * 60_000));
    const caioId = await recording(caio, new Date(now - 40 * 60_000));
    await stop(caioId, new Date(now - 10 * 60_000));
    expect((await capture(caio, caioId, { heldTab: true })).body).toEqual({ step: "wait" });
    expect(await row(caioId)).toMatchObject({ state: "summarizing", ended_reason: "waiting-capture", capture_of: null });
    await stop(liaId);
    const chosen = await capture(lia, liaId, { heldTab: true });
    expect(chosen.body).toEqual({ step: "transcribe", siblings: [{ meetingId: caioId, email: caio.email, keyVersion: 1 }] });
    expect(await row(liaId)).toMatchObject({ ended_reason: "capturing", capture_of: null });
    expect(await row(caioId)).toMatchObject({ ended_reason: "waiting-capture", capture_of: liaId });
    expect((await capture(caio, caioId, { heldTab: true })).body).toEqual({ step: "wait" });
    expect((await capture(lia, liaId, { heldTab: true })).body.step).toBe("transcribe");
  });

  it("prefere quem tem o som da chamada, mesmo gravando menos tempo", async () => {
    const now = Date.now();
    await inRoom(lia, new Date(now - 50 * 60_000));
    await inRoom(caio, new Date(now - 50 * 60_000));
    const liaId = await recording(lia, new Date(now - 45 * 60_000));
    const caioId = await recording(caio, new Date(now - 20 * 60_000));
    await stop(liaId, new Date(now - 60_000));
    expect((await capture(lia, liaId, { heldTab: false })).body).toEqual({ step: "wait" });
    await stop(caioId);
    expect((await capture(caio, caioId, { heldTab: true })).body).toEqual({ step: "transcribe", siblings: [{ meetingId: liaId, email: lia.email, keyVersion: 1 }] });
    expect((await capture(lia, liaId)).body).toEqual({ step: "wait" });
  });

  it("entrega a transcrição cifrada para quem estava na mesma chamada e fecha as duas", async () => {
    const now = Date.now();
    await inRoom(lia, new Date(now - 30 * 60_000));
    await inRoom(caio, new Date(now - 30 * 60_000));
    const liaId = await recording(lia, new Date(now - 25 * 60_000));
    const caioId = await recording(caio, new Date(now - 20 * 60_000));
    await stop(caioId, new Date(now - 60_000));
    await capture(caio, caioId, { heldTab: true });
    await stop(liaId);
    expect((await capture(lia, liaId, { heldTab: true })).body.step).toBe("transcribe");

    expect(await deliver(caio, caioId, delivery(liaId))).toMatchObject({ status: 409, body: { error: "not-capturing" } });
    expect(await deliver(lia, liaId, delivery(caioId, 2))).toMatchObject({ status: 409, body: { error: "stale-key" } });
    expect(await deliver(lia, liaId, { ...delivery(caioId), sealed: "texto aberto" })).toMatchObject({ status: 400, body: { error: "not-sealed" } });
    expect(await deliver(lia, liaId, { ...delivery(caioId), signature: bytes(10) })).toMatchObject({ status: 400, body: { error: "invalid-delivery" } });
    expect(await deliver(bia, liaId, delivery(caioId))).toMatchObject({ status: 404 });

    const sent = delivery(caioId);
    expect(await deliver(lia, liaId, sent)).toEqual({ status: 200, body: { meetingId: caioId } });
    expect((await capture(lia, liaId, { heldTab: true })).body).toEqual({ step: "transcribe", siblings: [] });
    expect((await capture(caio, caioId)).body).toEqual({
      step: "import",
      delivery: { fromMeetingId: liaId, fromEmail: lia.email, keyVersion: 1, wrap: sent.wrap, sealed: sent.sealed, signature: sent.signature },
    });
    expect((await pending(caio)).deliveries.map((item) => [item.meetingId, item.fromEmail])).toEqual([[caioId, lia.email]]);
    expect((await pending(lia)).deliveries).toEqual([]);

    expect((await capture(lia, liaId, { done: true })).body).toEqual({ step: "done" });
    expect((await capture(caio, caioId, { done: true })).body).toEqual({ step: "done" });
    expect(await row(liaId)).toMatchObject({ state: "ready" });
    expect(await row(caioId)).toMatchObject({ state: "ready", capture_of: liaId });
    expect((await pending(caio)).deliveries).toEqual([]);
    const left = await database.pool.query("SELECT 1 FROM sealed_captures WHERE meeting_id = ANY($1::text[])", [[liaId, caioId]]);
    expect(left.rows).toHaveLength(0);

    const source = (owner: Person, id: string) => ({ id, speakers: [], ownerId: owner.id, ownerName: owner.name, ownerEmail: owner.email, ownerAvatarUrl: null });
    const seenByLia = await noteParticipants(database.pool, source(lia, liaId), { id: lia.id, email: lia.email }, true);
    expect(seenByLia.map((person) => [person.email, person.recorded, Boolean(person.receivedAt)])).toEqual([
      [lia.email, true, false],
      [caio.email, false, true],
    ]);
    expect((await noteParticipants(database.pool, source(lia, liaId), { id: lia.id, email: lia.email }, false)).some((person) => person.receivedAt)).toBe(false);
    expect((await noteParticipants(database.pool, source(lia, liaId), { id: bia.id, email: bia.email }, true)).some((person) => person.receivedAt)).toBe(false);
    expect((await noteParticipants(database.pool, source(caio, caioId), { id: caio.id, email: caio.email }, true)).some((person) => person.receivedAt)).toBe(false);
  });

  it("chamada mista: as gravações sem cifra não esperam nem recebem a cifrada, e a cifrada transcreve no próprio grupo", async () => {
    const now = Date.now();
    await inRoom(lia, new Date(now - 30 * 60_000));
    await inRoom(caio, new Date(now - 30 * 60_000));
    await inRoom(bia, new Date(now - 30 * 60_000));
    const sealedId = await recording(lia, new Date(now - 25 * 60_000));
    const openId = await recording(caio, new Date(now - 28 * 60_000), false);
    const otherOpenId = await recording(bia, new Date(now - 20 * 60_000), false);
    const summarized: string[] = [];
    await endMeeting(database.pool, openId, "stopped", new Date(now - 60_000));
    expect(await finishAppRecording(database.pool, openId, (id) => summarized.push(id))).toEqual({ kind: "waiting" });
    await endMeeting(database.pool, otherOpenId, "stopped");
    expect(await finishAppRecording(database.pool, otherOpenId, (id) => summarized.push(id))).toMatchObject({ kind: "chosen", meeting: { id: openId }, siblings: [{ id: otherOpenId }] });
    expect(summarized).toEqual([openId]);
    expect(await row(sealedId)).toMatchObject({ state: "recording", capture_of: null });
    await stop(sealedId);
    expect((await capture(lia, sealedId, { heldTab: true })).body).toEqual({ step: "transcribe", siblings: [] });
    expect(await row(otherOpenId)).toMatchObject({ capture_of: openId });
    expect(await row(openId)).toMatchObject({ capture_of: null });
  });

  it("se a gravação escolhida some sem entregar, a outra transcreve o próprio áudio", async () => {
    const now = Date.now();
    await inRoom(lia, new Date(now - 30 * 60_000));
    await inRoom(caio, new Date(now - 30 * 60_000));
    const liaId = await recording(lia, new Date(now - 25 * 60_000));
    const caioId = await recording(caio, new Date(now - 20 * 60_000));
    await stop(caioId, new Date(now - 60_000));
    await capture(caio, caioId, { heldTab: true });
    await stop(liaId);
    await capture(lia, liaId, { heldTab: true });
    expect((await capture(caio, caioId)).body).toEqual({ step: "wait" });
    await database.pool.query("UPDATE meetings SET updated_at = now() - make_interval(secs => $2) WHERE id = $1", [liaId, CAPTURE_SILENCE_SECONDS + 30]);
    expect((await capture(caio, caioId)).body).toEqual({ step: "transcribe", siblings: [] });
    expect(await row(caioId)).toMatchObject({ ended_reason: "capturing", capture_of: null });
    expect(await deliver(lia, liaId, delivery(caioId))).toMatchObject({ status: 409, body: { error: "not-waiting" } });
    expect((await capture(caio, caioId)).body).toEqual({ step: "transcribe", siblings: [] });
  });

  it("se a escolhida termina sem entregar para alguém, essa pessoa transcreve sozinha", async () => {
    const now = Date.now();
    await inRoom(lia, new Date(now - 30 * 60_000));
    await inRoom(caio, new Date(now - 30 * 60_000));
    const liaId = await recording(lia, new Date(now - 25 * 60_000));
    const caioId = await recording(caio, new Date(now - 20 * 60_000));
    await stop(caioId, new Date(now - 60_000));
    await capture(caio, caioId, { heldTab: true });
    await stop(liaId);
    await capture(lia, liaId, { heldTab: true });
    await capture(lia, liaId, { done: true });
    expect((await capture(caio, caioId)).body).toEqual({ step: "transcribe", siblings: [] });
  });

  it("quem parou de perguntar não é escolhido, mas ainda recebe a entrega", async () => {
    const now = Date.now();
    await inRoom(lia, new Date(now - 30 * 60_000));
    await inRoom(caio, new Date(now - 30 * 60_000));
    const liaId = await recording(lia, new Date(now - 25 * 60_000));
    const caioId = await recording(caio, new Date(now - 28 * 60_000));
    await stop(caioId, new Date(now - 60_000));
    await capture(caio, caioId, { heldTab: true });
    await database.pool.query("UPDATE meetings SET updated_at = now() - interval '5 minutes' WHERE id = $1", [caioId]);
    await stop(liaId);
    expect((await capture(lia, liaId, { heldTab: false })).body).toEqual({ step: "transcribe", siblings: [{ meetingId: caioId, email: caio.email, keyVersion: 1 }] });
    expect(await releaseAbandonedSealedCaptures(database.pool, new Date(Date.now() + (ABANDONED_WAIT_SECONDS + 60) * 1000))).not.toContain(caioId);
    expect(await deliver(lia, liaId, delivery(caioId))).toMatchObject({ status: 200 });
    await capture(lia, liaId, { done: true });
    expect((await pending(caio)).deliveries.map((item) => item.meetingId)).toEqual([caioId]);
  });

  it("sozinha na chamada, a gravação cifrada transcreve e quem ficou esperando à toa é liberado depois", async () => {
    const now = Date.now();
    const aloneId = await recording(bia, new Date(now - 10 * 60_000));
    await stop(aloneId);
    expect((await capture(bia, aloneId, { heldTab: true })).body).toEqual({ step: "transcribe", siblings: [] });
    expect((await capture(bia, aloneId, { done: true })).body).toEqual({ step: "done" });

    await inRoom(lia, new Date(now - 30 * 60_000));
    await inRoom(caio, new Date(now - 30 * 60_000));
    const waitingId = await recording(lia, new Date(now - 25 * 60_000));
    const stillId = await recording(caio, new Date(now - 25 * 60_000));
    await stop(waitingId, new Date(now - 60_000));
    expect((await capture(lia, waitingId)).body).toEqual({ step: "wait" });
    expect(await releaseAbandonedSealedCaptures(database.pool, new Date(Date.now() + (ABANDONED_WAIT_SECONDS + 60) * 1000))).toContain(waitingId);
    expect(await row(waitingId)).toMatchObject({ state: "ready" });
    expect((await capture(lia, waitingId)).body).toEqual({ step: "transcribe", siblings: [] });
    await endMeeting(database.pool, stillId, "stopped");
  });

  it("recusa gravação que não é cifrada, de outra pessoa ou ainda gravando", async () => {
    const openId = await recording(lia, new Date(Date.now() - 60_000), false);
    await stop(openId);
    expect(await capture(lia, openId)).toMatchObject({ status: 409, body: { error: "not-sealed-meeting" } });
    const sealedId = await recording(lia, new Date(Date.now() - 60_000));
    expect(await capture(lia, sealedId)).toMatchObject({ status: 409, body: { error: "still-recording" } });
    expect(await capture(caio, sealedId)).toMatchObject({ status: 404 });
    process.env.AVEIA_E2E = "off";
    expect(await capture(lia, sealedId)).toMatchObject({ status: 404 });
  });
});
