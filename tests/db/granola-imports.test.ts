import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { GranolaMeetingRefusal, GranolaRefusal, GranolaToolRefusal } from "@/lib/granola/auth";
import type { GranolaClient } from "@/lib/granola/client";
import {
  buildGranolaPreview,
  countGranolaCopies,
  type GranolaDeps,
  loadGranolaImport,
  pauseGranolaCopy,
  readGranolaSnapshot,
  removeGranolaCopies,
  resumeGranolaCopy,
  runGranolaCopy,
  saveGranolaLogin,
  startGranolaCopy,
} from "@/lib/granola/imports";
import type { GranolaListedMeeting, GranolaNote } from "@/lib/granola/parse";
import { previewFor } from "@/lib/granola/service";
import { createMeeting } from "@/lib/meetings";
import { addMeetingToPersonalFolder, createPersonalFolder, listPersonalFolders } from "@/lib/personal-folders";
import { granolaTemplateIds, hasDismissedGranolaNotice } from "@/lib/preferences";
import { queryMeeting } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

type Person = { id: string; email: string; name: string };

const CICLO = { id: "f-ciclo", title: "Ciclo 2026" };
const DISCOVERY = { id: "f-discovery", title: "Discovery" };
const PESSOAL = { id: "f-pessoal", title: "Pessoal" };

const FOLDERS = [
  { ...CICLO, parentId: null },
  { ...DISCOVERY, parentId: CICLO.id },
  { ...PESSOAL, parentId: null },
];

function listedMeetings(): GranolaListedMeeting[] {
  return Array.from({ length: 12 }, (_, index) => {
    const number = index + 1;
    const folders = number <= 3 ? [DISCOVERY] : number <= 6 ? [CICLO] : number <= 9 ? [PESSOAL] : [];
    return { id: `g-${number}`, title: `Reunião ${number}`, meetingAt: `2026-0${(number % 9) + 1}-10T13:00:00.000Z`, folders };
  });
}

function noteFor(id: string): GranolaNote {
  return {
    id,
    title: `Reunião ${id.slice(2)}`,
    meetingAt: "2026-10-10T13:00:00.000Z",
    privateNotes: id === "g-1" ? "Lembrar do prazo" : "",
    summary: "# Decisões\n\n- Fica o filtro novo\n- Sexta tem revisão",
    folders: [],
  };
}

const TRANSCRIPT = "[0:05] Microphone: Bom dia\n\n[1:30] System audio (Caio Tavares): Bom dia, vamos começar";

type FakeOptions = { onNotes?: (call: number) => Promise<void> | void };

function fakeGranola(options: FakeOptions = {}): GranolaClient & { noteCalls: string[][] } {
  const noteCalls: string[][] = [];
  return {
    noteCalls,
    account: async () => ({ email: "lia@granola.exemplo.com", plan: "business" }),
    folders: async () => FOLDERS,
    meetings: async () => listedMeetings(),
    notes: async (ids) => {
      noteCalls.push(ids);
      await options.onNotes?.(noteCalls.length);
      return ids.map(noteFor);
    },
    transcript: async () => ({ text: TRANSCRIPT, recorder: "Lia Granola" }),
    templates: async () => [
      { title: "Checkpoint", description: "Acompanhar o time.", sections: ["Feito", "Travado"] },
      { title: "1:1", description: "", sections: ["Pauta"] },
    ],
  };
}

describe.skipIf(!hasTestDatabase)("Granola copy", () => {
  let database: TestDatabase;
  const previousEnv = { ...process.env };
  const sealKey = randomBytes(32);
  let people = 0;

  const newPerson = async (): Promise<Person> => {
    people += 1;
    return insertUser(database.pool, `pessoa${people}@exemplo.com`, `Pessoa ${people}`);
  };

  const connect = async (person: Person, token = "sealed-token") => saveGranolaLogin(database.pool, person.id, "lia@granola.exemplo.com", token);

  const copyWith = async (person: Person, client: GranolaClient) => {
    const deps: GranolaDeps = { client, sealKey, now: () => new Date("2026-11-03T12:00:00Z") };
    await runGranolaCopy(database.pool, person.id, deps);
  };

  const granolaMeetings = async (person: Person) =>
    (
      await database.pool.query<{ id: string; external_id: string | null; state: string; visibility: string; deleted_at: Date | null }>(
        "SELECT id, external_id, state, visibility, deleted_at FROM meetings WHERE owner_id = $1 AND source = 'granola' ORDER BY external_id",
        [person.id],
      )
    ).rows;

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_TOKEN_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("previews folders at the top level, with subfolders and meetings without a folder", async () => {
    const lia = await newPerson();
    const preview = await buildGranolaPreview(database.pool, lia.id, await readGranolaSnapshot(fakeGranola()));
    expect(preview).toMatchObject({ email: "lia@granola.exemplo.com", freePlan: false, transcripts: true, total: 12, unfiled: 3, templates: 2 });
    expect(preview.folders).toEqual([
      { id: CICLO.id, title: CICLO.title, subfolders: [DISCOVERY.title], count: 6 },
      { id: PESSOAL.id, title: PESSOAL.title, subfolders: [], count: 3 },
    ]);
    expect(preview.oldest).toBe("2026-01-10T13:00:00.000Z");
    expect(preview.meetings.every((meeting) => !meeting.copied)).toBe(true);
  });

  it("copies the chosen folders into personal folders, with transcript, notes and templates", async () => {
    const lia = await newPerson();
    const existing = await createPersonalFolder(database.pool, lia.id, "ciclo 2026");
    await connect(lia);
    expect(await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id], includeUnfiled: true, includeTemplates: true })).toBe(true);
    const client = fakeGranola();
    await copyWith(lia, client);

    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "done", connected: false, total: 9, copied: 9, error: null });
    expect(client.noteCalls.map((ids) => ids.length)).toEqual([9]);
    const meetings = await granolaMeetings(lia);
    expect(meetings.map((meeting) => meeting.external_id)).toEqual(["g-1", "g-10", "g-11", "g-12", "g-2", "g-3", "g-4", "g-5", "g-6"]);
    expect(meetings.every((meeting) => meeting.state === "ready" && meeting.visibility === "private")).toBe(true);

    const first = meetings.find((meeting) => meeting.external_id === "g-1");
    const lines = await queryMeeting<{ speaker: string; source: string; text: string }>(
      database.pool,
      "SELECT speaker, source, text FROM transcript_lines WHERE meeting_id = $1 ORDER BY at",
      [first?.id],
    );
    expect(lines.rows).toEqual([
      { speaker: "Lia Granola", source: "mic", text: "Bom dia" },
      { speaker: "Caio Tavares", source: "tab", text: "Bom dia, vamos começar" },
    ]);
    const note = await queryMeeting<{ my_notes: string; generated: { sections: { title: string; items: { text: string }[] }[] } }>(
      database.pool,
      "SELECT my_notes, generated FROM notes WHERE meeting_id = $1",
      [first?.id],
    );
    expect(note.rows[0]?.my_notes).toBe("Lembrar do prazo");
    expect(note.rows[0]?.generated.sections).toEqual([
      { title: "Decisões", items: [{ text: "Fica o filtro novo", mine: false }, { text: "Sexta tem revisão", mine: false }] },
    ]);

    const folders = await listPersonalFolders(database.pool, { id: lia.id, email: lia.email });
    expect(folders.map((folder) => [folder.id, folder.meetingCount])).toEqual([[existing.id, 6]]);
    expect(await countGranolaCopies(database.pool, lia.id)).toEqual({ meetings: 9, folders: 1, templates: 2, templatesMissingInstructions: 2 });
    expect(await granolaTemplateIds(database.pool, lia.id)).toHaveLength(2);
    expect(await hasDismissedGranolaNotice(database.pool, lia.id)).toBe(true);
  });

  it("skips meetings and templates already copied when the person searches again", async () => {
    const lia = await newPerson();
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [PESSOAL.id], includeUnfiled: false, includeTemplates: true });
    await copyWith(lia, fakeGranola());
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [PESSOAL.id, CICLO.id], includeUnfiled: false, includeTemplates: true });
    const again = fakeGranola();
    await copyWith(lia, again);
    expect(again.noteCalls.flat()).toEqual(["g-1", "g-2", "g-3", "g-4", "g-5", "g-6"]);
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "done", total: 9, copied: 9 });
    expect((await granolaMeetings(lia)).length).toBe(9);
    expect(await countGranolaCopies(database.pool, lia.id)).toMatchObject({ meetings: 9, folders: 2, templates: 2 });
    const preview = await buildGranolaPreview(database.pool, lia.id, await readGranolaSnapshot(fakeGranola()));
    expect(preview.meetings.filter((meeting) => meeting.copied)).toHaveLength(9);
  });

  it("stops before the next meeting when the person pauses, and continues from where it stopped", async () => {
    const lia = await newPerson();
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id, PESSOAL.id], includeUnfiled: true, includeTemplates: false });
    const transcriptsBeforePause = 3;
    const pausing = fakeGranola();
    let transcripts = 0;
    await copyWith(lia, {
      ...pausing,
      transcript: async (id) => {
        transcripts += 1;
        if (transcripts === transcriptsBeforePause) await pauseGranolaCopy(database.pool, lia.id);
        return pausing.transcript(id);
      },
    });
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "stopped", error: "paused", connected: true, total: 12, copied: transcriptsBeforePause });

    expect(await resumeGranolaCopy(database.pool, lia.id)).toBe(true);
    const rest = fakeGranola();
    await copyWith(lia, rest);
    expect(rest.noteCalls.flat()).toHaveLength(12 - transcriptsBeforePause);
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "done", total: 12, copied: 12 });
    expect(await countGranolaCopies(database.pool, lia.id)).toMatchObject({ meetings: 12, folders: 2, templates: 0 });
  });

  it("runs again when the person continues while the paused copy is still saving", async () => {
    const lia = await newPerson();
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id], includeUnfiled: false, includeTemplates: false });
    const granola = fakeGranola();
    let transcripts = 0;
    let paused = false;
    let continued = false;
    const deps: GranolaDeps = {
      sealKey,
      now: () => new Date("2026-11-03T12:00:00Z"),
      client: {
        ...granola,
        transcript: async (id) => {
          transcripts += 1;
          if (transcripts === 2) {
            await pauseGranolaCopy(database.pool, lia.id);
            paused = true;
          }
          return granola.transcript(id);
        },
      },
    };
    const pool = new Proxy(database.pool, {
      get(target, property) {
        const value = Reflect.get(target, property, target);
        if (property !== "query") return typeof value === "function" ? value.bind(target) : value;
        return async (...args: Parameters<typeof target.query>) => {
          if (paused && !continued && String(args[0]).startsWith("UPDATE granola_imports SET total")) {
            continued = true;
            expect(await resumeGranolaCopy(database.pool, lia.id)).toBe(true);
            await runGranolaCopy(pool, lia.id, deps);
          }
          return target.query(...args);
        };
      },
    });

    await runGranolaCopy(pool, lia.id, deps);
    expect(continued).toBe(true);
    await vi.waitFor(async () => expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "done", total: 6, copied: 6 }));
    expect((await granolaMeetings(lia)).length).toBe(6);
  });

  it("keeps the login when Granola stops answering, and drops it when Granola refuses", async () => {
    const lia = await newPerson();
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, fakeGranola({ onNotes: () => { throw new GranolaRefusal("unavailable", "mcp-503"); } }));
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "stopped", error: "unavailable", connected: true, copied: 0 });
    expect(await resumeGranolaCopy(database.pool, lia.id)).toBe(true);
    await copyWith(lia, fakeGranola({ onNotes: () => { throw new GranolaRefusal("revoked", "mcp-401"); } }));
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "stopped", error: "revoked", connected: false });
    expect(await resumeGranolaCopy(database.pool, lia.id)).toBe(false);
  });

  const linesPerMeeting = async (person: Person) =>
    (
      await database.pool.query<{ external_id: string; lines: number }>(
        `SELECT m.external_id, count(tl.id)::int AS lines FROM meetings m LEFT JOIN transcript_lines tl ON tl.meeting_id = m.id
         WHERE m.owner_id = $1 GROUP BY m.external_id ORDER BY m.external_id`,
        [person.id],
      )
    ).rows.map((row) => [row.external_id, row.lines]);

  it("copies the summary and notes without the transcript on the free plan, and stops asking after a few refusals", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const lia = await newPerson();
    let asked = 0;
    const refusing: GranolaClient = {
      ...fakeGranola(),
      account: async () => ({ email: "lia@granola.exemplo.com", plan: "free" }),
      transcript: async () => {
        asked += 1;
        throw new GranolaToolRefusal("tool-get_meeting_transcript: Internal error", false);
      },
    };
    expect(await buildGranolaPreview(database.pool, lia.id, await readGranolaSnapshot(refusing))).toMatchObject({ freePlan: true, transcripts: false });
    asked = 0;
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, refusing);

    expect(asked).toBe(3);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "done", total: 6, copied: 6, error: null });
    const kept = await database.pool.query<{ lines: number; summaries: number; with_my_notes: number }>(
      `SELECT
         (SELECT count(*)::int FROM transcript_lines WHERE meeting_id IN (SELECT id FROM meetings WHERE owner_id = $1)) AS lines,
         (SELECT count(*)::int FROM notes WHERE generated IS NOT NULL AND meeting_id IN (SELECT id FROM meetings WHERE owner_id = $1)) AS summaries,
         (SELECT count(*)::int FROM notes WHERE my_notes <> '' AND meeting_id IN (SELECT id FROM meetings WHERE owner_id = $1)) AS with_my_notes`,
      [lia.id],
    );
    expect(kept.rows[0]).toEqual({ lines: 0, summaries: 6, with_my_notes: 1 });
  });

  it("copies without the transcript on a paid plan only when Granola says the plan does not include it", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const lia = await newPerson();
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [PESSOAL.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, {
      ...fakeGranola(),
      transcript: async () => {
        throw new GranolaToolRefusal("tool-get_meeting_transcript: Meeting transcripts over MCP are disabled by your admin", true);
      },
    });
    warn.mockRestore();
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "done", total: 3, copied: 3 });
    expect(await linesPerMeeting(lia)).toEqual([
      ["g-7", 0],
      ["g-8", 0],
      ["g-9", 0],
    ]);
  });

  it("copies a meeting Granola has no transcript for without it, and keeps the transcript of the others", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const lia = await newPerson();
    const base = fakeGranola();
    const withoutTranscript = new Set(["g-1", "g-2", "g-3"]);
    const granola: GranolaClient = {
      ...base,
      transcript: async (id) => {
        if (withoutTranscript.has(id)) throw new GranolaMeetingRefusal(`tool-get_meeting_transcript: ${id}: Meeting not found`);
        return base.transcript(id);
      },
    };
    expect((await buildGranolaPreview(database.pool, lia.id, await readGranolaSnapshot(granola))).transcripts).toBe(true);
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, granola);
    expect(warn).toHaveBeenCalledTimes(3);
    warn.mockRestore();
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "done", total: 6, copied: 6, error: null });
    expect(await linesPerMeeting(lia)).toEqual([
      ["g-1", 0],
      ["g-2", 0],
      ["g-3", 0],
      ["g-4", 2],
      ["g-5", 2],
      ["g-6", 2],
    ]);
  });

  it("stops a paid copy on any other tool error, and Continuar brings the transcript", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    const lia = await newPerson();
    const base = fakeGranola();
    const failingEverywhere: GranolaClient = {
      ...base,
      transcript: async () => {
        throw new GranolaToolRefusal("tool-get_meeting_transcript: Internal server error", false);
      },
    };
    expect((await buildGranolaPreview(database.pool, lia.id, await readGranolaSnapshot(failingEverywhere))).transcripts).toBe(true);
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, {
      ...base,
      transcript: async (id) => {
        if (id === "g-2") throw new GranolaToolRefusal("tool-get_meeting_transcript: Internal server error", false);
        return base.transcript(id);
      },
    });
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "stopped", error: "unavailable", connected: true });
    expect(await linesPerMeeting(lia)).toEqual([["g-1", 2]]);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();

    expect(await resumeGranolaCopy(database.pool, lia.id)).toBe(true);
    await copyWith(lia, fakeGranola());
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "done", total: 6, copied: 6 });
    expect((await linesPerMeeting(lia)).every(([, lines]) => lines === 2)).toBe(true);
  });

  it("uses the folders each meeting carries when the free plan cannot list folders, and stops a paid copy when listing fails", async () => {
    const lia = await newPerson();
    const failingFolders = (plan: string): GranolaClient => ({
      ...fakeGranola(),
      account: async () => ({ email: "lia@granola.exemplo.com", plan }),
      folders: async () => {
        throw new GranolaToolRefusal("tool-list_meeting_folders: Internal error", false);
      },
    });
    const preview = await buildGranolaPreview(database.pool, lia.id, await readGranolaSnapshot(failingFolders("free")));
    expect(preview.folders.map((folder) => [folder.title, folder.count])).toEqual([
      [CICLO.title, 3],
      [DISCOVERY.title, 3],
      [PESSOAL.title, 3],
    ]);

    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, failingFolders("business"));
    expect(await loadGranolaImport(database.pool, lia.id)).toMatchObject({ state: "stopped", error: "unavailable", connected: true, total: 0 });
    expect(await granolaMeetings(lia)).toEqual([]);
  });

  it("keeps the Granola answer for a while, but reads what already came from the database every time", async () => {
    const lia = await newPerson();
    let reads = 0;
    const base = fakeGranola();
    const counting: GranolaClient = {
      ...base,
      meetings: async () => {
        reads += 1;
        return base.meetings();
      },
    };
    const deps: GranolaDeps = { client: counting, sealKey };
    await expect(previewFor(database.pool, lia.id, deps, 0)).rejects.toMatchObject({ status: 409 });
    await connect(lia, "token-a");
    expect((await previewFor(database.pool, lia.id, deps, 0)).meetings.filter((meeting) => meeting.copied)).toHaveLength(0);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [PESSOAL.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, fakeGranola());
    await connect(lia, "token-a");
    expect((await previewFor(database.pool, lia.id, deps, 60_000)).meetings.filter((meeting) => meeting.copied)).toHaveLength(3);
    expect(reads).toBe(1);
    await connect(lia, "token-b");
    await previewFor(database.pool, lia.id, deps, 60_000);
    expect(reads).toBe(2);
    await previewFor(database.pool, lia.id, deps, 60_000 + 5 * 60_000);
    expect(reads).toBe(3);
  });

  it("removes what came, keeps folders that hold other meetings, and lets the person copy again", async () => {
    const lia = await newPerson();
    const viewer = { id: lia.id, email: lia.email };
    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [CICLO.id, PESSOAL.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, fakeGranola());
    const folders = await listPersonalFolders(database.pool, viewer);
    const ciclo = folders.find((folder) => folder.name === CICLO.title);
    const own = await createMeeting(database.pool, { ownerId: lia.id, title: "Gravada no ZumZum", source: "captions" });
    await addMeetingToPersonalFolder(database.pool, ciclo?.id ?? "", own, viewer);

    expect(await removeGranolaCopies(database.pool, lia.id)).toEqual({ meetings: 9, folders: 1 });
    expect((await granolaMeetings(lia)).every((meeting) => meeting.deleted_at !== null && meeting.external_id === null)).toBe(true);
    expect((await listPersonalFolders(database.pool, viewer)).map((folder) => [folder.name, folder.meetingCount])).toEqual([[CICLO.title, 1]]);
    expect(await loadGranolaImport(database.pool, lia.id)).toBeNull();

    await connect(lia);
    await startGranolaCopy(database.pool, lia.id, { folderIds: [PESSOAL.id], includeUnfiled: false, includeTemplates: false });
    await copyWith(lia, fakeGranola());
    expect(await countGranolaCopies(database.pool, lia.id)).toMatchObject({ meetings: 3, folders: 1 });
  });

  describe("routes", () => {
    const request = (method: string, path: string, email: string | null, body?: unknown) => {
      const headers: Record<string, string> = { "content-type": "application/json" };
      if (email) headers["x-auth-request-email"] = email;
      return new Request(`http://aveia.test${path}`, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
    };
    const context = { params: Promise.resolve({}) };

    it("asks for login, then shows the import and the counts once done", async () => {
      const { GET } = await import("@/app/api/granola/route");
      expect((await GET(request("GET", "/api/granola", null), context)).status).toBe(401);
      const lia = await newPerson();
      expect(await (await GET(request("GET", "/api/granola", lia.email), context)).json()).toEqual({ import: null, counts: null });
      await connect(lia);
      await startGranolaCopy(database.pool, lia.id, { folderIds: [PESSOAL.id], includeUnfiled: false, includeTemplates: false });
      await copyWith(lia, fakeGranola());
      const body = (await (await GET(request("GET", "/api/granola", lia.email), context)).json()) as { import: { state: string }; counts: { meetings: number } };
      expect(body.import.state).toBe("done");
      expect(body.counts.meetings).toBe(3);
    });

    it("refuses to remove while copying and to copy without the server key", async () => {
      const remove = (await import("@/app/api/granola/remove/route")).POST;
      const copy = (await import("@/app/api/granola/copy/route")).POST;
      const lia = await newPerson();
      await connect(lia);
      await startGranolaCopy(database.pool, lia.id, { folderIds: [PESSOAL.id], includeUnfiled: false, includeTemplates: false });
      expect((await remove(request("POST", "/api/granola/remove", lia.email), context)).status).toBe(409);
      expect((await copy(request("POST", "/api/granola/copy", lia.email, { folderIds: [PESSOAL.id] }), context)).status).toBe(503);
    });

    it("refuses to redo the summary of a Granola meeting that came without transcript", async () => {
      const { POST } = await import("@/app/api/meetings/[id]/regenerate/route");
      const lia = await newPerson();
      await connect(lia);
      await startGranolaCopy(database.pool, lia.id, { folderIds: [PESSOAL.id], includeUnfiled: false, includeTemplates: false });
      const warn = vi.spyOn(console, "warn").mockImplementation(() => undefined);
      await copyWith(lia, {
        ...fakeGranola(),
        transcript: async () => {
          throw new GranolaToolRefusal("tool-get_meeting_transcript: Transcripts are only available on paid plans", true);
        },
      });
      warn.mockRestore();
      const [meeting] = await granolaMeetings(lia);
      const response = await POST(request("POST", `/api/meetings/${meeting?.id}/regenerate`, lia.email, {}), { params: Promise.resolve({ id: meeting?.id ?? "" }) });
      expect(response.status).toBe(400);
      expect((await granolaMeetings(lia)).find((row) => row.id === meeting?.id)?.state).toBe("ready");
    });

    it("dismisses the home notice", async () => {
      const { POST } = await import("@/app/api/preferences/granola-notice/route");
      const lia = await newPerson();
      expect(await hasDismissedGranolaNotice(database.pool, lia.id)).toBe(false);
      expect((await POST(request("POST", "/api/preferences/granola-notice", lia.email), context)).status).toBe(200);
      expect(await hasDismissedGranolaNotice(database.pool, lia.id)).toBe(true);
    });
  });
});
