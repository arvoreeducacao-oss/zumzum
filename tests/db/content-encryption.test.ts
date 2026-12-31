import { randomBytes } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { countUnsealed, sealAllContent } from "../../scripts/lib/content-backfill.mjs";
import { forgetContentKeys, SEALED_PREFIX } from "../../scripts/lib/content-crypto.mjs";
import { holdCallAudio, processHeldCallAudio } from "@/lib/capture";
import { listDictations, saveDictation } from "@/lib/dictation/history";
import { searchMeetingsForViewer } from "@/lib/meeting-search";
import { assignSpeaker, listMeetingSpeakers } from "@/lib/meeting-speakers";
import {
  createMeeting,
  endMeeting,
  listMeetingsForViewer,
  listSpeakers,
  listTranscriptLines,
  loadMeetingWithoutAccessCheck,
  loadNote,
  saveGeneratedNotes,
  saveMyNotes,
  searchTranscriptLinesForViewer,
  updateMeetingFields,
  upsertCaptionLines,
} from "@/lib/meetings";
import type { GeneratedNotes } from "@/lib/notes/schema";
import { loadPreparation, savePreparation } from "@/lib/preparations";
import { readScreenshot, saveScreenshot } from "@/lib/screenshots";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };

const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), randomBytes(60)]);

const generated = (summary: string, item: string): GeneratedNotes => ({
  summary,
  sections: [{ title: "Decisions", items: [{ text: item, mine: true }] }],
  templateName: "Team meeting",
  model: "fake",
  tasks: [{ id: "0123456789abcdef", text: "Send the school list", owner: "Lia", kind: "explicit", mine: true }],
});

describe.skipIf(!hasTestDatabase)("content encryption in the app", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  let dataDir: string;
  const previousEnv = { ...process.env };
  const viewerOf = (person: Person) => ({ id: person.id, email: person.email });

  const rawDump = async (meetingId: string) => {
    const tables = await Promise.all([
      database.pool.query("SELECT title FROM meetings WHERE id = $1", [meetingId]),
      database.pool.query("SELECT speaker, text FROM transcript_lines WHERE meeting_id = $1", [meetingId]),
      database.pool.query("SELECT my_notes, generated FROM notes WHERE meeting_id = $1", [meetingId]),
      database.pool.query("SELECT my_notes, generated FROM note_versions WHERE meeting_id = $1", [meetingId]),
      database.pool.query("SELECT speaker, original_label FROM meeting_speakers WHERE meeting_id = $1", [meetingId]),
      database.pool.query("SELECT question, answer FROM ask_messages WHERE meeting_id = $1", [meetingId]),
      database.pool.query("SELECT app_name, window_title, encode(image, 'escape') AS image FROM meeting_screenshots WHERE meeting_id = $1", [meetingId]),
    ]);
    return JSON.stringify(tables.map((table) => table.rows));
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "example.com";
    process.env.AVEIA_CONTENT_ENCRYPTION = "on";
    process.env.AVEIA_CONTENT_KEY_PROVIDER = "local";
    process.env.AVEIA_CONTENT_LOCAL_KEY = randomBytes(32).toString("base64");
    delete process.env.AVEIA_ADMIN_EMAILS;
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@example.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@example.com", "Caio Tavares");
    dataDir = await mkdtemp(path.join(tmpdir(), "aveia-content-"));
  });

  afterAll(async () => {
    process.env = previousEnv;
    forgetContentKeys();
    delete (globalThis as GlobalWithPool).aveiaPool;
    await rm(dataDir, { recursive: true, force: true });
    await database?.drop();
  });

  it("keeps only sealed text in the database for a new meeting and reads it back in clear", async () => {
    const startedAt = new Date(Date.now() - 60 * 60 * 1000);
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Quarterly pilot review", source: "captions", now: startedAt });
    await upsertCaptionLines(database.pool, id, [
      { key: "l1", speaker: "Caio Tavares", text: "the pilot slipped a week", seenAt: startedAt.getTime() + 1000 },
      { key: "l2", speaker: "Lia Moreira", text: "then we tell the schools today", seenAt: startedAt.getTime() + 2000 },
    ]);
    await upsertCaptionLines(database.pool, id, [{ key: "l1", speaker: "Caio Tavares", text: "the pilot slipped a week again", seenAt: startedAt.getTime() + 1000 }]);
    await saveMyNotes(database.pool, id, "private draft about the pilot");
    await saveGeneratedNotes(database.pool, id, generated("Pilot moved to March", "Ship the pilot in March"), null);
    await saveScreenshot(database.pool, { meetingId: id, at: new Date(startedAt.getTime() + 3000), mime: "image/jpeg", image: JPEG, app: "Browser", window: "Pilot board" });

    const key = await database.pool.query<{ content_key: string }>("SELECT content_key FROM meetings WHERE id = $1", [id]);
    expect(key.rows[0]!.content_key.startsWith("local:v1:")).toBe(true);
    const dump = await rawDump(id);
    expect(dump).not.toMatch(/pilot|Caio Tavares|Lia Moreira|Pilot|Browser|schools/);
    expect(dump).toContain(SEALED_PREFIX);
    const notes = await database.pool.query("SELECT generated ->> 'templateName' AS template_name, generated ->> 'taskCount' AS task_count FROM notes WHERE meeting_id = $1", [id]);
    expect(notes.rows[0]).toEqual({ template_name: "Team meeting", task_count: "1" });

    expect((await loadMeetingWithoutAccessCheck(database.pool, id))?.title).toBe("Quarterly pilot review");
    expect((await listTranscriptLines(database.pool, id)).map((line) => [line.speaker, line.text])).toEqual([
      ["Caio Tavares", "the pilot slipped a week again"],
      ["Lia Moreira", "then we tell the schools today"],
    ]);
    const note = await loadNote(database.pool, id);
    expect(note.myNotes).toBe("private draft about the pilot");
    expect(note.generated?.summary).toBe("Pilot moved to March");
    expect(await listSpeakers(database.pool, id)).toEqual(["Caio Tavares", "Lia Moreira"]);
    const shot = await database.pool.query<{ id: string }>("SELECT id::text FROM meeting_screenshots WHERE meeting_id = $1", [id]);
    expect(Buffer.from((await readScreenshot(database.pool, id, shot.rows[0]!.id))!.image)).toEqual(JPEG);
  });

  it("finds sealed meetings by title, notes and speech, in the same shape as before", async () => {
    const base = Date.now() - 10 * 60 * 60 * 1000;
    const byTitle = await createMeeting(database.pool, { ownerId: lia.id, title: "Budget kickoff", source: "captions", now: new Date(base) });
    const byNotes = await createMeeting(database.pool, { ownerId: lia.id, title: "Weekly sync", source: "captions", now: new Date(base + 60_000) });
    await saveGeneratedNotes(database.pool, byNotes, generated("Nothing new", "Freeze the budget until May"), null);
    const bySpeech = await createMeeting(database.pool, { ownerId: lia.id, title: "Retro", source: "captions", now: new Date(base + 120_000) });
    await upsertCaptionLines(database.pool, bySpeech, [{ key: "s1", speaker: "Caio Tavares", text: "the BUDGET request is late", seenAt: base + 125_000 }]);
    const unrelated = await createMeeting(database.pool, { ownerId: lia.id, title: "Hiring", source: "captions", now: new Date(base + 180_000) });
    for (const id of [byTitle, byNotes, bySpeech, unrelated]) await endMeeting(database.pool, id, "stopped", new Date(base + 200_000));
    const listed = await listMeetingsForViewer(database.pool, viewerOf(lia), { kind: "all" }, "budget");
    expect(listed.map((item) => item.id).sort()).toEqual([byTitle, byNotes, bySpeech].sort());
    const search = await searchMeetingsForViewer(database.pool, viewerOf(lia), "budget");
    const found = Object.fromEntries(search.groups.flatMap((group) => group.results.map((result) => [result.item.id, { match: result.match, speaker: result.speaker }])));
    expect(found[byTitle]).toEqual({ match: "title", speaker: "" });
    expect(found[byNotes]).toEqual({ match: "notes", speaker: "" });
    expect(found[bySpeech]).toEqual({ match: "transcript", speaker: "Caio Tavares" });
    const lines = await searchTranscriptLinesForViewer(database.pool, viewerOf(lia), "budget", 10);
    expect(lines.map((hit) => [hit.meetingId, hit.meetingTitle, hit.text])).toEqual([[bySpeech, "Retro", "the BUDGET request is late"]]);
    expect(await listMeetingsForViewer(database.pool, viewerOf(caio), { kind: "all" }, "budget")).toEqual([]);
  });

  it("renames a sealed speaker and keeps who it is", async () => {
    const startedAt = Date.now() - 3 * 60 * 60 * 1000;
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Call", source: "captions", now: new Date(startedAt) });
    await upsertCaptionLines(database.pool, id, [
      { key: "a", speaker: "Pessoa 1", text: "hello", seenAt: startedAt + 1000 },
      { key: "b", speaker: "Pessoa 1", text: "bye", seenAt: startedAt + 2000 },
    ]);
    await saveGeneratedNotes(database.pool, id, { ...generated("Pessoa 1 said hello", "Pessoa 1 owns it"), tasks: [] }, null);
    const moved = await assignSpeaker(database.pool, id, lia.id, { from: "Pessoa 1", name: "Caio Tavares", userId: caio.id, email: null });
    expect(moved.renamed).toBe(2);
    expect(await listSpeakers(database.pool, id)).toEqual(["Caio Tavares"]);
    const speakers = await listMeetingSpeakers(database.pool, id, { withEmail: true });
    expect(speakers.map((speaker) => [speaker.speaker, speaker.userId, speaker.origin])).toEqual([["Caio Tavares", caio.id, "manual"]]);
    expect((await loadNote(database.pool, id)).generated?.summary).toBe("Caio Tavares said hello");
    expect(await rawDump(id)).not.toMatch(/Caio|Pessoa|hello/);
  });

  it("does not keep a new note version when the same notes are saved again", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Notes", source: "captions" });
    await saveMyNotes(database.pool, id, "first draft");
    await saveMyNotes(database.pool, id, "first draft");
    await saveMyNotes(database.pool, id, "second draft");
    const versions = await database.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM note_versions WHERE meeting_id = $1", [id]);
    expect(versions.rows[0]!.total).toBe(2);
    await updateMeetingFields(database.pool, id, { title: "Renamed notes" });
    expect((await loadMeetingWithoutAccessCheck(database.pool, id))?.title).toBe("Renamed notes");
  });

  it("seals what belongs to a person with that person's key", async () => {
    await savePreparation(database.pool, lia.id, "event1", {
      title: "Board prep",
      startsAt: null,
      onEndChosen: false,
      onEndFolderId: null,
      personalFolderIds: [],
      myNotes: "ask about the budget",
    });
    await saveDictation(database.pool, lia.id, { mode: "dictate", app: "Mail", raw: "dear board", text: "Dear board,", words: 2, durationMs: 900, model: null });
    const key = await database.pool.query<{ content_key: string | null }>("SELECT content_key FROM users WHERE id = $1", [lia.id]);
    expect(key.rows[0]!.content_key?.startsWith("local:v1:")).toBe(true);
    const raw = await database.pool.query("SELECT p.title, p.my_notes, d.raw, d.text FROM meeting_preparations p, dictations d WHERE p.user_id = $1 AND d.user_id = $1", [lia.id]);
    expect(JSON.stringify(raw.rows)).not.toMatch(/board|budget/i);
    expect(await loadPreparation(database.pool, lia.id, "event1")).toMatchObject({ title: "Board prep", myNotes: "ask about the budget" });
    expect((await listDictations(database.pool, lia.id)).map((entry) => [entry.raw, entry.text])).toEqual([["dear board", "Dear board,"]]);
  });

  it("keeps held call audio sealed on disk and hands it back in clear", async () => {
    const id = await createMeeting(database.pool, { ownerId: lia.id, title: "Held", source: "app" });
    const audio = new Uint8Array(randomBytes(128));
    await holdCallAudio(database.pool, { meetingId: id, source: "tab", startedAt: 1000, mime: "audio/webm", audio }, dataDir);
    const stored = await database.pool.query<{ file_path: string }>("SELECT file_path FROM held_call_audio WHERE meeting_id = $1", [id]);
    const onDisk = await readFile(stored.rows[0]!.file_path);
    expect(onDisk.subarray(0, SEALED_PREFIX.length).toString()).toBe(SEALED_PREFIX);
    const heard: Uint8Array[] = [];
    await processHeldCallAudio(database.pool, id, async (_source, input) => {
      heard.push(input.audio);
    });
    expect(heard.map((bytes) => Buffer.from(bytes))).toEqual([Buffer.from(audio)]);
  });

  it("backfill seals old clear rows once, and the app still reads them", async () => {
    const startedAt = new Date(Date.now() - 30 * 60 * 60 * 1000);
    const id = "legacy-meeting-1";
    await database.pool.query(
      `INSERT INTO meetings (id, owner_id, title, state, source, started_at, ended_at, visibility) VALUES ($1, $2, 'Legacy pilot review', 'ready', 'captions', $3, $3, 'private')`,
      [id, lia.id, startedAt],
    );
    await database.pool.query(
      `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text) VALUES
         ($1, 'k1', $2, 'caption', 'Pessoa 2', 'legacy line about the pilot'),
         ($1, 'k2', $2, 'caption', '', 'line without speaker')`,
      [id, startedAt],
    );
    await database.pool.query("INSERT INTO notes (meeting_id, my_notes, generated) VALUES ($1, 'legacy private notes', $2::jsonb)", [id, JSON.stringify(generated("Legacy summary", "Legacy decision"))]);
    await database.pool.query("UPDATE notes SET my_notes = 'legacy private notes, edited' WHERE meeting_id = $1", [id]);
    await database.pool.query("INSERT INTO meeting_speakers (meeting_id, speaker, original_label, origin) VALUES ($1, 'Pessoa 2', 'Pessoa 2', 'ai')", [id]);
    await database.pool.query("INSERT INTO ask_messages (meeting_id, user_id, question, answer) VALUES ($1, $2, 'legacy question', 'legacy answer')", [id, lia.id]);
    await database.pool.query("INSERT INTO ask_messages (meeting_id, user_id, question, answer) VALUES (NULL, $1, 'global question', 'global answer')", [caio.id]);
    await database.pool.query(
      "INSERT INTO meeting_screenshots (meeting_id, at, mime, bytes, image, app_name, window_title) VALUES ($1, $2, 'image/jpeg', $3, $4, 'Browser', 'Legacy board')",
      [id, startedAt, JPEG.length, JPEG],
    );
    await database.pool.query("INSERT INTO meeting_preparations (user_id, event_id, title, my_notes) VALUES ($1, 'legacy-event', 'Legacy prep', 'legacy prep notes')", [caio.id]);
    await database.pool.query("INSERT INTO dictations (user_id, mode, raw, text) VALUES ($1, 'dictate', 'legacy raw', 'legacy text')", [caio.id]);
    await database.pool.query(
      "INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, started_at, ended_at) VALUES ($1, 't1', 'abc-defg-hij', 'Legacy Person', $2, $2)",
      [caio.id, startedAt],
    );
    const filePath = path.join(dataDir, "legacy.audio");
    const audio = randomBytes(96);
    await writeFile(filePath, audio);
    await database.pool.query("INSERT INTO held_call_audio (meeting_id, source, started_at, mime, bytes, file_path) VALUES ($1, 'tab', 1, 'audio/webm', 96, $2)", [id, filePath]);
    const versionsBefore = await database.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM note_versions WHERE meeting_id = $1", [id]);

    const before = await countUnsealed(database.pool);
    expect(before.transcript_lines).toBeGreaterThanOrEqual(2);
    expect(before.meetings_without_key).toBeGreaterThanOrEqual(1);
    expect(await rawDump(id)).toContain("legacy line about the pilot");

    const sealed = await sealAllContent(database.pool);
    expect(sealed.meeting_keys).toBeGreaterThanOrEqual(1);
    expect(sealed.audio_files).toBe(1);
    const after = await countUnsealed(database.pool);
    for (const [table, total] of Object.entries(after)) {
      if (table !== "meetings_total") expect([table, total]).toEqual([table, 0]);
    }
    expect(await rawDump(id)).not.toMatch(/legacy|Legacy|Pessoa|Browser/);
    const versionsAfter = await database.pool.query<{ total: number }>("SELECT count(*)::int AS total FROM note_versions WHERE meeting_id = $1", [id]);
    expect(versionsAfter.rows[0]!.total).toBe(versionsBefore.rows[0]!.total);
    expect((await readFile(filePath)).subarray(0, SEALED_PREFIX.length).toString()).toBe(SEALED_PREFIX);

    expect((await loadMeetingWithoutAccessCheck(database.pool, id))?.title).toBe("Legacy pilot review");
    expect((await listTranscriptLines(database.pool, id)).map((line) => [line.speaker, line.text])).toEqual([
      ["Pessoa 2", "legacy line about the pilot"],
      ["", "line without speaker"],
    ]);
    expect(await loadNote(database.pool, id)).toMatchObject({ myNotes: "legacy private notes, edited", generated: { summary: "Legacy summary" } });
    expect((await listMeetingSpeakers(database.pool, id, { withEmail: false })).map((speaker) => [speaker.speaker, speaker.origin])).toEqual([["Pessoa 2", "ai"]]);
    expect(await loadPreparation(database.pool, caio.id, "legacy-event")).toMatchObject({ title: "Legacy prep", myNotes: "legacy prep notes" });
    expect((await listDictations(database.pool, caio.id)).map((entry) => entry.text)).toEqual(["legacy text"]);
    const shot = await database.pool.query<{ id: string }>("SELECT id::text FROM meeting_screenshots WHERE meeting_id = $1", [id]);
    expect(Buffer.from((await readScreenshot(database.pool, id, shot.rows[0]!.id))!.image)).toEqual(JPEG);
    const heard: Uint8Array[] = [];
    await processHeldCallAudio(database.pool, id, async (_source, input) => {
      heard.push(input.audio);
    });
    expect(heard.map((bytes) => Buffer.from(bytes))).toEqual([audio]);
    expect((await listMeetingsForViewer(database.pool, viewerOf(lia), { kind: "all" }, "legacy line")).map((item) => item.id)).toEqual([id]);

    expect(await sealAllContent(database.pool)).toEqual({});
  });
});
