import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createMeeting, endMeeting } from "@/lib/meetings";
import { CAPTURE_SILENCE_SECONDS } from "@/lib/sealed-capture";
import { createDeviceToken } from "@/lib/users";
import { sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string; token: string };
type Body = Record<string, unknown> & { step?: string; error?: string };

const BASE = "http://aveia.test";
const ROOM = "sel-umar-eun";
const MINUTE = 60_000;

const sealedText = () => `e2e:v1:${randomBytes(96).toString("base64url")}`;
const bytes = (size: number) => randomBytes(size).toString("base64url");

describe.skipIf(!hasTestDatabase)("one meeting per call in sealed recordings", () => {
  let database: TestDatabase;
  let people: Person[];
  const previousEnv = { ...process.env };
  let t0 = 0;
  const at = (minutes: number) => new Date(t0 + minutes * MINUTE);

  const person = async (email: string, name: string): Promise<Person> => {
    const user = await insertUser(database.pool, email, name);
    const token = (await createDeviceToken(database.pool, user.id, `Mac de ${name}`, "app")).token;
    await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [user.id, randomBytes(64), randomBytes(64)]);
    return { ...user, token };
  };

  const send = async (route: () => Promise<Record<string, unknown>>, method: string, who: Person, path: string, id: string, body: unknown) => {
    const handler = (await route())[method] as (request: Request, context: { params: Promise<{ id: string }> }) => Promise<Response>;
    const response = await handler(
      new Request(`${BASE}${path}`, { method, headers: { authorization: `Bearer ${who.token}`, "content-type": "application/json" }, body: JSON.stringify(body) }),
      { params: Promise.resolve({ id }) },
    );
    return { status: response.status, body: (await response.json()) as Body };
  };

  const step = (who: Person, id: string, body: Record<string, unknown> = { heldTab: true, oneMeeting: true }) =>
    send(() => import("@/app/api/app/e2e/meetings/[id]/capture/route"), "POST", who, `/api/app/e2e/meetings/${id}/capture`, id, body);

  const merge = (who: Person, ownId: string, body: Record<string, unknown>) =>
    send(() => import("@/app/api/app/e2e/meetings/[id]/capture/merge/route"), "PUT", who, `/api/app/e2e/meetings/${ownId}/capture/merge`, ownId, body);

  const imported = (who: Person, chosenId: string, ids: string[]) =>
    send(() => import("@/app/api/app/e2e/meetings/[id]/capture/merges/route"), "POST", who, `/api/app/e2e/meetings/${chosenId}/capture/merges`, chosenId, { imported: ids });

  const pending = async (who: Person) => {
    const { GET } = await import("@/app/api/app/e2e/captures/route");
    const response = await GET(new Request(`${BASE}/api/app/e2e/captures`, { headers: { authorization: `Bearer ${who.token}` } }), { params: Promise.resolve({}) });
    return (await response.json()) as { deliveries: unknown[]; merges: { meetingId: string; fromMeetingId: string }[] };
  };

  const row = async (id: string) =>
    (
      await database.pool.query<{ state: string; capture_of: string | null; merged_into: string | null; deleted: boolean; visibility: string }>(
        "SELECT state, capture_of, merged_into, deleted_at IS NOT NULL AS deleted, visibility FROM meetings WHERE id = $1",
        [id],
      )
    ).rows[0]!;

  const shares = async (id: string) => (await database.pool.query<{ email: string }>("SELECT email FROM meeting_shares WHERE meeting_id = $1 ORDER BY email", [id])).rows.map((share) => share.email);

  const recording = async (who: Person, from: number, sealed = true) => {
    await database.pool.query(
      "INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, participant_id, started_at, ended_at) VALUES ($1, $2, $3, 'Someone', '', $4, $5)",
      [who.id, `${who.id}-${from}-${randomBytes(3).toString("hex")}`, ROOM, at(from), at(60)],
    );
    await sealWrittenRows(database.pool, { userId: who.id });
    const id = await createMeeting(database.pool, { ownerId: who.id, title: "", source: "app", extRoomId: `app:${randomBytes(6).toString("hex")}`, now: at(from) });
    if (sealed) await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [id]);
    await database.pool.query("UPDATE meetings SET last_beat_at = now() WHERE id = $1", [id]);
    return id;
  };

  const stop = (id: string, minute?: number) => endMeeting(database.pool, id, "receiving-app-audio", minute === undefined ? new Date() : at(minute));

  const delivery = (meetingId: string, keyVersion = 1) => ({ meetingId, keyVersion, wrap: bytes(80), sealed: sealedText(), signature: bytes(64) });

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_LIVE_TRANSCRIPTION;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    people = [];
    for (const [email, name] of [
      ["lia.moreira@exemplo.com", "Lia Moreira"],
      ["caio.tavares@exemplo.com", "Caio Tavares"],
      ["bia.nunes@exemplo.com", "Bia Nunes"],
      ["davi.lopes@exemplo.com", "Davi Lopes"],
      ["eva.prado@exemplo.com", "Eva Prado"],
    ]) {
      people.push(await person(email!, name!));
    }
  });

  beforeEach(async () => {
    process.env.AVEIA_E2E = "on";
    process.env.AVEIA_ONE_MEETING_PER_CALL = "on";
    t0 = Date.now() - 60 * MINUTE;
    await database.pool.query("DELETE FROM speaker_turns");
    await database.pool.query("UPDATE meetings SET deleted_at = now(), capture_of = NULL WHERE deleted_at IS NULL");
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  const halfAndHalf = async () => {
    const [lia, caio] = people as [Person, Person];
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 25);
    await database.pool.query("INSERT INTO meeting_participants (meeting_id, email, name) VALUES ($1, 'ana@outro.com', 'Ana'), ($1, 'bia.nunes@exemplo.com', 'Bia Nunes')", [liaId]);
    await stop(liaId, 35);
    expect((await step(lia, liaId)).body).toEqual({ step: "wait" });
    await stop(caioId);
    return { lia, caio, liaId, caioId };
  };

  it("A leaves halfway, B joins halfway: B sends only its own part to A, and A becomes the only meeting", async () => {
    const { lia, caio, liaId, caioId } = await halfAndHalf();
    const caioStep = await step(caio, caioId);
    expect(caioStep.body).toEqual({ step: "merge", into: { meetingId: liaId, email: lia.email, keyVersion: 1 }, windows: [{ from: at(35).getTime(), to: expect.any(Number) }] });
    expect(await row(caioId)).toMatchObject({ capture_of: liaId });

    const chosen = await step(lia, liaId);
    expect(chosen.body).toEqual({ step: "transcribe", siblings: [], oneMeeting: { awaiting: 1, merges: [], audience: [people[2]!.email, caio.email] } });

    const bia = people[2]!;
    const biaId = await recording(bia, 50);
    await stop(biaId);
    expect(await merge(bia, biaId, delivery(liaId))).toMatchObject({ status: 409 });
    expect(await merge(caio, caioId, delivery(liaId, 2))).toMatchObject({ status: 409, body: { error: "stale-key" } });
    expect(await merge(caio, caioId, delivery(biaId))).toMatchObject({ status: 409, body: { error: "not-merging" } });
    expect(await merge(caio, caioId, { ...delivery(liaId), sealed: "texto aberto" })).toMatchObject({ status: 400, body: { error: "not-sealed" } });
    const sent = delivery(liaId);
    expect(await merge(caio, caioId, sent)).toEqual({ status: 200, body: { meetingId: liaId } });
    expect((await step(caio, caioId)).body).toEqual({ step: "merged", meetingId: liaId });

    const ready = await step(lia, liaId);
    expect(ready.body).toEqual({
      step: "transcribe",
      siblings: [],
      oneMeeting: { awaiting: 0, merges: [{ fromMeetingId: caioId, fromEmail: caio.email, keyVersion: 1, wrap: sent.wrap, sealed: sent.sealed, signature: sent.signature }], audience: [bia.email, caio.email] },
    });
    expect(await imported(caio, liaId, [caioId])).toMatchObject({ body: { imported: 0 } });
    expect(await imported(lia, liaId, [caioId])).toMatchObject({ body: { imported: 1 } });
    expect(((await step(lia, liaId)).body.oneMeeting as { merges: unknown[] }).merges).toEqual([]);

    expect((await step(lia, liaId, { done: true })).body).toEqual({ step: "done" });
    expect(await row(liaId)).toMatchObject({ state: "ready", visibility: "people", deleted: false });
    expect(await row(caioId)).toMatchObject({ deleted: true, merged_into: liaId });
    expect(await shares(liaId)).toEqual([bia.email, caio.email]);
    expect((await step(caio, caioId)).body).toEqual({ step: "merged", meetingId: liaId });
    expect((await step(caio, caioId, { done: true })).body).toEqual({ step: "done" });
    expect((await pending(caio)).merges).toEqual([]);
  });

  it("a late part: the copy waits outside the trash, joins A after A finished, and only then goes to the trash", async () => {
    const { lia, caio, liaId, caioId } = await halfAndHalf();
    expect((await step(caio, caioId)).body.step).toBe("merge");
    await step(lia, liaId);
    await step(lia, liaId, { done: true });
    expect(await row(liaId)).toMatchObject({ state: "ready", deleted: false });
    expect(await row(caioId)).toMatchObject({ deleted: false, merged_into: null, capture_of: liaId });
    expect((await step(caio, caioId)).body.step).toBe("merge");
    expect(await merge(caio, caioId, delivery(liaId))).toMatchObject({ status: 200 });
    expect((await pending(lia)).merges.map((item) => [item.meetingId, item.fromMeetingId])).toEqual([[liaId, caioId]]);
    expect(await imported(lia, liaId, [caioId])).toMatchObject({ body: { imported: 1, refused: 0 } });
    expect((await pending(lia)).merges).toEqual([]);
    expect(await row(caioId)).toMatchObject({ deleted: true, merged_into: liaId });
    expect(await row(liaId)).toMatchObject({ visibility: "people" });
    expect(await shares(liaId)).toContain(caio.email);
  });

  it("a chosen app that already finished is never taken over: the silent copy still hands its part", async () => {
    const { lia, caio, liaId, caioId } = await halfAndHalf();
    await step(caio, caioId);
    await step(lia, liaId);
    await step(lia, liaId, { done: true });
    await database.pool.query("UPDATE meetings SET updated_at = now() - make_interval(secs => $2) WHERE id = $1", [liaId, CAPTURE_SILENCE_SECONDS + 30]);
    const after = await step(caio, caioId);
    expect(after.body).toEqual({ step: "merge", into: { meetingId: liaId, email: lia.email, keyVersion: 1 }, windows: [{ from: at(35).getTime(), to: expect.any(Number) }] });
    expect(await row(caioId)).toMatchObject({ capture_of: liaId, deleted: false });
    expect(await row(liaId)).toMatchObject({ capture_of: null });
  });

  it("a part refused for its domain or key never reaches the trash: the copy keeps its own meeting", async () => {
    const { lia, caio, liaId, caioId } = await halfAndHalf();
    await step(caio, caioId);
    await step(lia, liaId);
    expect((await step(caio, caioId, { done: true })).body).toEqual({ step: "done" });
    await step(lia, liaId, { done: true });
    expect(await row(caioId)).toMatchObject({ deleted: false, merged_into: null });
  });

  it("a part the chosen app refuses comes back out of the trash to its own meeting", async () => {
    const { lia, caio, liaId, caioId } = await halfAndHalf();
    await step(caio, caioId);
    await step(lia, liaId);
    expect(await merge(caio, caioId, delivery(liaId))).toMatchObject({ status: 200 });
    await step(lia, liaId, { done: true });
    expect(await row(caioId)).toMatchObject({ deleted: true, merged_into: liaId });
    expect(await imported(lia, liaId, [])).toMatchObject({ status: 400 });
    const refused = await send(() => import("@/app/api/app/e2e/meetings/[id]/capture/merges/route"), "POST", lia, `/api/app/e2e/meetings/${liaId}/capture/merges`, liaId, { refused: [caioId] });
    expect(refused.body).toEqual({ imported: 0, refused: 1 });
    expect(await row(caioId)).toMatchObject({ deleted: false, merged_into: null });
    expect((await pending(lia)).merges).toEqual([]);
  });

  it("five people record the whole call: the others are told it merged and nobody transcribes twice", async () => {
    const ids: string[] = [];
    for (const [index, who] of people.entries()) ids.push(await recording(who, index * 0.25));
    for (const [index, id] of ids.slice(0, 4).entries()) {
      await stop(id, 59.9 - index * 0.1);
      expect((await step(people[index]!, id)).body).toEqual({ step: "wait" });
    }
    await stop(ids[4]!);
    await Promise.all(people.map((who, index) => step(who, ids[index]!)));
    const outcomes = [];
    for (const [index, who] of people.entries()) outcomes.push(await step(who, ids[index]!));
    const chosenIndex = outcomes.findIndex((outcome) => outcome.body.step === "transcribe");
    const chosenId = ids[chosenIndex]!;
    expect(outcomes[chosenIndex]!.body.oneMeeting).toMatchObject({ awaiting: 0, merges: [] });
    for (const [index, outcome] of outcomes.entries()) if (index !== chosenIndex) expect(outcome.body).toEqual({ step: "merged", meetingId: chosenId });
    await step(people[chosenIndex]!, chosenId, { done: true });
    expect((await shares(chosenId)).length).toBe(4);
    for (const id of ids) if (id !== chosenId) expect(await row(id)).toMatchObject({ deleted: true, merged_into: chosenId });
  });

  it("an app that does not know one meeting per call keeps the call as before", async () => {
    const [lia, caio] = people as [Person, Person];
    const liaId = await recording(lia, 0);
    const caioId = await recording(caio, 25);
    await stop(liaId, 35);
    await step(lia, liaId, { heldTab: true });
    await stop(caioId);
    await step(caio, caioId);
    const chosen = await step(lia, liaId, { heldTab: true });
    expect(chosen.body).toEqual({ step: "transcribe", siblings: [{ meetingId: caioId, email: caio.email, keyVersion: 1 }] });
    expect((await step(caio, caioId)).body).toEqual({ step: "wait" });
    await step(lia, liaId, { done: true });
    expect(await row(caioId)).toMatchObject({ deleted: false, merged_into: null });
  });

  it("when the chosen app disappears, the other recording takes the call and the first one joins it later", async () => {
    const { lia, caio, liaId, caioId } = await halfAndHalf();
    await step(caio, caioId);
    await step(lia, liaId);
    await database.pool.query("UPDATE meetings SET updated_at = now() - make_interval(secs => $2) WHERE id = $1", [liaId, CAPTURE_SILENCE_SECONDS + 30]);
    const taken = await step(caio, caioId);
    expect(taken.body).toMatchObject({ step: "transcribe", siblings: [], oneMeeting: { awaiting: 1 } });
    expect(await row(caioId)).toMatchObject({ capture_of: null });
    expect(await row(liaId)).toMatchObject({ capture_of: caioId });
    const back = await step(lia, liaId);
    expect(back.body).toEqual({ step: "merge", into: { meetingId: caioId, email: caio.email, keyVersion: 1 }, windows: [{ from: at(0).getTime(), to: expect.any(Number) }] });
    expect(await merge(lia, liaId, delivery(caioId))).toMatchObject({ status: 200 });
    await step(caio, caioId, { done: true });
    expect(await row(liaId)).toMatchObject({ deleted: true, merged_into: caioId });
    expect(await shares(caioId)).toContain(lia.email);
  });

  it("a mixed call: the open recording never joins the sealed meeting", async () => {
    const [lia, caio, bia] = people as [Person, Person, Person];
    const liaId = await recording(lia, 0);
    const openId = await recording(bia, 0, false);
    const caioId = await recording(caio, 25);
    await endMeeting(database.pool, openId, "stopped", at(59));
    await stop(liaId, 35);
    await step(lia, liaId);
    await stop(caioId);
    await step(caio, caioId);
    await step(lia, liaId);
    expect(await merge(caio, caioId, delivery(liaId))).toMatchObject({ status: 200 });
    await step(lia, liaId, { done: true });
    expect(await row(openId)).toMatchObject({ capture_of: null, merged_into: null, deleted: false });
    expect(await row(caioId)).toMatchObject({ merged_into: liaId });
  });
});
