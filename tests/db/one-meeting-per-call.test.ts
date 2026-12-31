import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { deliverCapture, finishAppRecording, mergeCallGaps, type CaptureOutcome } from "@/lib/capture";
import { forwardMeetingTranscript } from "@/lib/colmeia";
import { queueColmeiaResend, queueListedResend } from "@/lib/colmeia-resend";
import { listPendingWraps } from "@/lib/e2e-sharing";
import { meetingSubtitle, weekSummary } from "@/lib/meeting-list-view";
import { createMeeting, endMeeting, listMeetingsForViewer, readMeetingAs, restoreMeetingFromTrash } from "@/lib/meetings";
import { queryMeeting, sealWrittenRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type Person = { id: string; email: string; name: string };
type Recorder = { who: Person; from: number; to: number; sealed?: boolean };
type Recorded = Recorder & { id: string };

const ROOM = "cal-lunc-hhh";
const MINUTE = 60_000;
const COLMEIA_ENV = {
  AVEIA_COLMEIA: "on",
  COLMEIA_HOOK_URL: "https://colmeia.exemplo.com/hooks/conversations",
  COLMEIA_INBOUND_TOKEN: "colmeia-inbound-token-for-the-one-meeting-test",
  COLMEIA_ACCESS_CLIENT_ID: "id-de-teste",
  COLMEIA_ACCESS_CLIENT_SECRET: "segredo-de-teste",
  ALLOWED_DOMAINS: "exemplo.com,parceiro.com",
  AVEIA_PUBLIC_URL: "https://zumzum.exemplo.com",
};

describe.skipIf(!hasTestDatabase)("one meeting per call", () => {
  let database: TestDatabase;
  let people: Person[];
  const previousEnv = { ...process.env };
  let t0 = 0;

  const at = (minutes: number) => new Date(t0 + minutes * MINUTE);

  const row = async (id: string) =>
    (
      await database.pool.query<{ state: string; capture_of: string | null; merged_into: string | null; deleted: boolean; visibility: string; share_transcript: boolean }>(
        "SELECT state, capture_of, merged_into, deleted_at IS NOT NULL AS deleted, visibility, share_transcript FROM meetings WHERE id = $1",
        [id],
      )
    ).rows[0]!;

  const spoken = async (id: string) =>
    (await queryMeeting<{ text: string; speaker: string }>(database.pool, "SELECT text, speaker FROM transcript_lines WHERE meeting_id = $1 AND source IN ('mic', 'tab') ORDER BY at, key", [id])).rows;

  const shares = async (id: string) => (await database.pool.query<{ email: string }>("SELECT email FROM meeting_shares WHERE meeting_id = $1 ORDER BY email", [id])).rows.map((share) => share.email);

  const heldAudio = async (id: string) => (await database.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM held_call_audio WHERE meeting_id = $1", [id])).rows[0]!.total;

  const record = async (recorder: Recorder): Promise<Recorded> => {
    const id = await createMeeting(database.pool, { ownerId: recorder.who.id, title: "Weekly", source: "app", extRoomId: `app:${recorder.who.id}-${recorder.from}`, now: at(recorder.from) });
    if (recorder.sealed) await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [id]);
    await database.pool.query(
      "INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, participant_id, started_at, ended_at) VALUES ($1, $2, $3, 'Someone', '', $4, $5)",
      [recorder.who.id, `${id}-turn`, ROOM, at(recorder.from), at(recorder.to)],
    );
    await sealWrittenRows(database.pool, { userId: recorder.who.id });
    if (!recorder.sealed) {
      for (let minute = Math.ceil(recorder.from / 5) * 5; minute < recorder.to; minute += 5) {
        await database.pool.query("INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES ($1, $2, $3, 'tab', 'Pessoa 1', $4)", [id, `tab-${minute}`, at(minute), `minute ${minute}`]);
      }
      await database.pool.query("INSERT INTO held_call_audio (meeting_id, source, started_at, mime, bytes, file_path) VALUES ($1, 'tab', $2, 'audio/wav', 3, $3)", [id, at(recorder.from).getTime(), `/nonexistent/${id}.audio`]);
      await sealWrittenRows(database.pool, { meetingId: id });
    }
    return { ...recorder, id };
  };

  const call = async (recorders: Recorder[]): Promise<{ recorded: Recorded[]; outcomes: CaptureOutcome[] }> => {
    const recorded: Recorded[] = [];
    for (const recorder of recorders) recorded.push(await record(recorder));
    const outcomes: CaptureOutcome[] = [];
    for (const stopping of [...recorded].filter((one) => !one.sealed).sort((left, right) => left.to - right.to)) {
      for (const other of recorded) {
        if (other.to > stopping.to) await database.pool.query("UPDATE meetings SET last_beat_at = $2 WHERE id = $1", [other.id, at(stopping.to)]);
      }
      await endMeeting(database.pool, stopping.id, "stopped", at(stopping.to));
      outcomes.push(await finishAppRecording(database.pool, stopping.id, () => {}, at(stopping.to)));
    }
    return { recorded, outcomes };
  };

  const chosenOf = (outcomes: CaptureOutcome[]) => {
    const last = outcomes.at(-1)!;
    if (last.kind !== "chosen") throw new Error(`expected a chosen recording, got ${last.kind}`);
    return last.meeting.id;
  };

  const minutes = (from: number, to: number) => {
    const found: string[] = [];
    for (let minute = Math.ceil(from / 5) * 5; minute < to; minute += 5) found.push(`minute ${minute}`);
    return found;
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com,parceiro.com";
    people = [];
    for (const [email, name] of [
      ["lia.moreira@exemplo.com", "Lia Moreira"],
      ["caio.tavares@exemplo.com", "Caio Tavares"],
      ["bia.nunes@exemplo.com", "Bia Nunes"],
      ["davi.lopes@exemplo.com", "Davi Lopes"],
      ["eva.prado@exemplo.com", "Eva Prado"],
    ]) {
      people.push(await insertUser(database.pool, email!, name!));
    }
  });

  beforeEach(async () => {
    t0 = Date.now() - 24 * 60 * MINUTE + Math.floor(Math.random() * 1000) * MINUTE;
    await database.pool.query("DELETE FROM speaker_turns");
    await database.pool.query("UPDATE meetings SET deleted_at = now(), capture_of = NULL WHERE deleted_at IS NULL");
    delete process.env.AVEIA_ONE_MEETING_PER_CALL;
  });

  afterAll(async () => {
    process.env = previousEnv;
    await database.drop();
  });

  const halfAndHalf = () => {
    const [lia, caio] = people as [Person, Person];
    return [
      { who: lia, from: 0, to: 35 },
      { who: caio, from: 25, to: 60 },
    ];
  };

  it("with the flag off, A and B keep two meetings and the part only B recorded is lost, as before", async () => {
    const { recorded, outcomes } = await call(halfAndHalf());
    const [a, b] = recorded as [Recorded, Recorded];
    expect(outcomes.map((outcome) => outcome.kind)).toEqual(["waiting", "chosen"]);
    const chosen = chosenOf(outcomes);
    expect(chosen).toBe(a.id);
    expect(await heldAudio(b.id)).toBe(0);
    const transcribed: string[] = [];
    expect(await mergeCallGaps(database.pool, chosen, async (id) => void transcribed.push(id))).toBe(0);
    expect(transcribed).toEqual([]);
    expect(await deliverCapture(database.pool, chosen, () => {})).toEqual([b.id]);
    expect((await spoken(a.id)).map((line) => line.text)).toEqual(minutes(0, 35));
    expect((await spoken(b.id)).map((line) => line.text)).toEqual(minutes(0, 35));
    expect(await row(b.id)).toMatchObject({ deleted: false, merged_into: null, capture_of: a.id });
    expect(await row(a.id)).toMatchObject({ visibility: "private" });
    expect(await shares(a.id)).toEqual([]);
  });

  it("A leaves halfway and B joins halfway: one meeting with the whole call, shared with both", async () => {
    process.env.AVEIA_ONE_MEETING_PER_CALL = "on";
    const [lia, caio] = people as [Person, Person];
    const { recorded, outcomes } = await call(halfAndHalf());
    const [a, b] = recorded as [Recorded, Recorded];
    const chosen = chosenOf(outcomes);
    expect(chosen).toBe(a.id);
    expect(await heldAudio(b.id)).toBe(1);

    const transcribed: string[] = [];
    expect(await mergeCallGaps(database.pool, chosen, async (id) => void transcribed.push(id))).toBe(minutes(35, 60).length);
    expect(transcribed).toEqual([b.id]);
    expect(await deliverCapture(database.pool, chosen, () => {})).toEqual([]);

    const lines = await spoken(a.id);
    expect(lines.map((line) => line.text)).toEqual(minutes(0, 60));
    expect(new Set(lines.filter((line) => Number(line.text.split(" ")[1]) >= 35).map((line) => line.speaker))).toEqual(new Set(["Pessoa 2"]));
    expect(await row(a.id)).toMatchObject({ visibility: "people", share_transcript: true, deleted: false, merged_into: null });
    expect(await row(b.id)).toMatchObject({ state: "ready", deleted: true, merged_into: a.id });
    expect(await heldAudio(b.id)).toBe(0);
    expect(await shares(a.id)).toEqual([caio.email]);

    const seenByCaio = await readMeetingAs(database.pool, a.id, { id: caio.id, email: caio.email });
    expect(seenByCaio?.access).toMatchObject({ role: "people", canRead: true, canReadTranscript: true });
    const oldLink = await readMeetingAs(database.pool, b.id, { id: caio.id, email: caio.email });
    expect(oldLink?.access.inTrash).toBe(true);
    expect(oldLink?.meeting.mergedInto).toBe(a.id);
    expect((await readMeetingAs(database.pool, a.id, { id: lia.id, email: lia.email }))?.access.role).toBe("owner");
  });

  it("five people record the whole call: one transcription, four copies in the trash, outside guests left out", async () => {
    process.env.AVEIA_ONE_MEETING_PER_CALL = "on";
    const recorders = people.map((who, index) => ({ who, from: index * 0.25, to: 60 - index * 0.2 }));
    const { recorded, outcomes } = await call(recorders);
    const chosen = chosenOf(outcomes);
    const siblings = recorded.filter((one) => one.id !== chosen);
    expect(siblings).toHaveLength(4);
    for (const sibling of siblings) expect(await heldAudio(sibling.id)).toBe(0);
    const someone = siblings[0]!;
    await database.pool.query(
      `INSERT INTO meeting_participants (meeting_id, email, name) VALUES
         ($1, 'gil.ramos@exemplo.com', 'Gil Ramos'), ($1, 'ana@outro.com', 'Ana'), ($1, 'rui@parceiro.com', 'Rui')`,
      [someone.id],
    );
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, email, origin) VALUES ($1, 'Visitante', 'visitante@fora.com', 'manual')", [chosen]);

    const transcribed: string[] = [];
    expect(await mergeCallGaps(database.pool, chosen, async (id) => void transcribed.push(id))).toBe(0);
    expect(transcribed).toEqual([]);
    await deliverCapture(database.pool, chosen, () => {});

    const owner = recorded.find((one) => one.id === chosen)!.who;
    const expected = [...people.filter((person) => person.id !== owner.id).map((person) => person.email), "gil.ramos@exemplo.com"].sort();
    expect(await shares(chosen)).toEqual(expected);
    for (const sibling of siblings) expect(await row(sibling.id)).toMatchObject({ deleted: true, merged_into: chosen });
    expect((await spoken(chosen)).map((line) => line.text)).toEqual(minutes(recorded.find((one) => one.id === chosen)!.from, 60));
  });

  it("who recorded from another allowed domain finds the one meeting in Minhas, never a copy in the trash", async () => {
    process.env.AVEIA_ONE_MEETING_PER_CALL = "on";
    const [lia, caio] = people as [Person, Person];
    const leo = await insertUser(database.pool, "leo.bispo@parceiro.com", "Leo Bispo");
    const { recorded, outcomes } = await call([
      { who: lia, from: 0, to: 60 },
      { who: leo, from: 5, to: 55 },
    ]);
    const [a, b] = recorded as [Recorded, Recorded];
    const chosen = chosenOf(outcomes);
    expect(chosen).toBe(a.id);
    await database.pool.query("INSERT INTO meeting_participants (meeting_id, email, name) VALUES ($1, 'rui@parceiro.com', 'Rui'), ($1, $2, 'Caio Tavares')", [b.id, caio.email]);
    await mergeCallGaps(database.pool, chosen, async () => {});
    await deliverCapture(database.pool, chosen, () => {});
    expect(await row(b.id)).toMatchObject({ deleted: true, merged_into: chosen });
    expect(await shares(chosen)).toEqual([caio.email, leo.email]);

    const asLeo = { id: leo.id, email: leo.email };
    const ids = async (kind: "all" | "mine" | "shared" | "trash") => (await listMeetingsForViewer(database.pool, asLeo, { kind })).map((item) => item.id);
    expect(await ids("all")).toEqual([chosen]);
    expect(await ids("mine")).toEqual([chosen]);
    expect(await ids("shared")).toEqual([]);
    expect(await ids("trash")).toEqual([]);
    const [listed] = await listMeetingsForViewer(database.pool, asLeo, { kind: "mine" });
    expect(listed).toMatchObject({ recorded: true, inCall: true });
    expect(meetingSubtitle(listed!, leo.id)).not.toContain("Compartilhada por");
    expect(weekSummary([listed!], leo.id, new Date())).toMatch(/^1 reunião gravada esta semana\./);
    expect((await listMeetingsForViewer(database.pool, { id: caio.id, email: caio.email }, { kind: "shared" })).map((item) => item.id)).toEqual([chosen]);
    expect((await listMeetingsForViewer(database.pool, { id: caio.id, email: caio.email }, { kind: "mine" })).map((item) => item.id)).toEqual([]);
    expect((await readMeetingAs(database.pool, chosen, asLeo))?.access).toMatchObject({ role: "people", canRead: true, canReadTranscript: true, canShare: true, canEdit: true });

    await restoreMeetingFromTrash(database.pool, b.id);
    expect(await row(b.id)).toMatchObject({ deleted: true, merged_into: chosen });
    expect(await ids("trash")).toEqual([]);

    await database.pool.query("INSERT INTO meeting_e2e (meeting_id) VALUES ($1)", [chosen]);
    for (const who of [leo, caio]) {
      await database.pool.query("INSERT INTO user_keys (user_id, version, public_identity, account_signature) VALUES ($1, 1, $2, $3)", [who.id, randomBytes(64), randomBytes(64)]);
    }
    const [pending] = await listPendingWraps(database.pool, lia.id, { meetingId: chosen });
    expect(pending?.recipients.map((recipient) => [recipient.email, recipient.recorded])).toEqual([
      [caio.email, false],
      [leo.email, true],
    ]);
  });

  it("a mixed call: the sealed recording is never joined into the open one", async () => {
    process.env.AVEIA_ONE_MEETING_PER_CALL = "on";
    const [lia, caio, bia] = people as [Person, Person, Person];
    const { recorded, outcomes } = await call([
      { who: lia, from: 0, to: 35 },
      { who: caio, from: 25, to: 60 },
      { who: bia, from: 0, to: 60, sealed: true },
    ]);
    const sealed = recorded.find((one) => one.sealed)!;
    const chosen = chosenOf(outcomes);
    await mergeCallGaps(database.pool, chosen, async () => {});
    await deliverCapture(database.pool, chosen, () => {});
    expect(await row(sealed.id)).toMatchObject({ state: "recording", capture_of: null, merged_into: null, deleted: false });
    expect(await spoken(sealed.id)).toEqual([]);
    expect(await shares(chosen)).toEqual([caio.email]);
  });

  it("a meeting that ended in a link or folder keeps its sharing and the copies stay as before", async () => {
    process.env.AVEIA_ONE_MEETING_PER_CALL = "on";
    const { recorded, outcomes } = await call(halfAndHalf());
    const [a, b] = recorded as [Recorded, Recorded];
    const chosen = chosenOf(outcomes);
    await mergeCallGaps(database.pool, chosen, async () => {});
    await database.pool.query("UPDATE meetings SET visibility = 'link' WHERE id = $1", [a.id]);
    expect(await deliverCapture(database.pool, chosen, () => {})).toEqual([b.id]);
    expect(await row(b.id)).toMatchObject({ deleted: false, merged_into: null });
    expect(await row(a.id)).toMatchObject({ visibility: "link" });
    expect((await spoken(b.id)).map((line) => line.text)).toEqual(minutes(0, 60));
  });

  it("only the single meeting goes to Colmeia, never a joined copy, not even after it is restored", async () => {
    process.env.AVEIA_ONE_MEETING_PER_CALL = "on";
    const { recorded, outcomes } = await call(halfAndHalf());
    const [a, b] = recorded as [Recorded, Recorded];
    const chosen = chosenOf(outcomes);
    await mergeCallGaps(database.pool, chosen, async () => {});
    await deliverCapture(database.pool, chosen, () => {});
    await database.pool.query("UPDATE meetings SET state = 'ready' WHERE id = ANY($1::text[])", [[a.id, b.id]]);
    const fetcher = vi.fn(async () => new Response("{}", { status: 200 }));
    expect(await forwardMeetingTranscript(database.pool, b.id, { env: COLMEIA_ENV, fetcher, attendees: async () => [] })).toBe("not-forwarded");
    await restoreMeetingFromTrash(database.pool, b.id);
    expect(await forwardMeetingTranscript(database.pool, b.id, { env: COLMEIA_ENV, fetcher, attendees: async () => [] })).toBe("not-forwarded");
    expect(fetcher).not.toHaveBeenCalled();
    await queueColmeiaResend(database.pool, 90);
    expect(await queueListedResend(database.pool, [b.id])).toBe(0);
    const queued = (await database.pool.query<{ meeting_id: string }>("SELECT meeting_id FROM colmeia_deliveries WHERE meeting_id = ANY($1::text[])", [[a.id, b.id]])).rows.map((one) => one.meeting_id);
    expect(queued).toEqual([a.id]);
  });
});
