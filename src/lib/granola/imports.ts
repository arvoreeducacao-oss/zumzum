import type pg from "pg";
import { LIMITS } from "@/lib/config";
import { newMeetingContent, sealGeneratedNotes } from "@/lib/content";
import { type Db, withTransaction } from "@/lib/db";
import { newMeetingId } from "@/lib/ids";
import { createPersonalFolder } from "@/lib/personal-folders";
import { dismissGranolaNotice, granolaTemplateIds, rememberGranolaTemplates } from "@/lib/preferences";
import { createTemplate } from "@/lib/templates";
import { type Fetcher, type GranolaGrant, freshGrant, GranolaMeetingRefusal, GranolaRefusal, GranolaToolRefusal, refreshGrant, sealGrant, unsealGrant } from "./auth";
import { type GranolaClient, granolaClient, type GranolaTranscript, NOTES_BATCH_SIZE } from "./client";
import { openGranolaSession } from "./mcp";
import { type GranolaFolder, type GranolaListedMeeting, type GranolaNote, type GranolaTemplate, parseTranscriptLines, summaryToNotes } from "./parse";

export type GranolaImportState = "previewing" | "copying" | "stopped" | "done";

export type GranolaImport = {
  granolaEmail: string;
  connected: boolean;
  state: GranolaImportState;
  folderIds: string[];
  includeUnfiled: boolean;
  includeTemplates: boolean;
  total: number;
  copied: number;
  error: string | null;
  finishedAt: Date | null;
};

export type GranolaSelection = { folderIds: string[]; includeUnfiled: boolean; includeTemplates: boolean };

export type GranolaPreviewFolder = { id: string; title: string; subfolders: string[]; count: number };

export type GranolaPreview = {
  email: string;
  freePlan: boolean;
  transcripts: boolean;
  total: number;
  oldest: string | null;
  newest: string | null;
  folders: GranolaPreviewFolder[];
  unfiled: number;
  templates: number;
  meetings: { folderIds: string[]; copied: boolean }[];
};

export type GranolaDeps = { client?: GranolaClient; sealKey: Buffer; fetcher?: Fetcher; now?: () => Date };

export type GranolaSnapshot = {
  account: { email: string; plan: string };
  folders: GranolaFolder[];
  meetings: GranolaListedMeeting[];
  templates: GranolaTemplate[];
  transcripts: boolean;
};

type ImportRow = {
  granola_email: string;
  token_sealed: string | null;
  state: GranolaImportState;
  folder_ids: string[];
  include_unfiled: boolean;
  include_templates: boolean;
  total: number;
  copied: number;
  error: string | null;
  finished_at: Date | null;
};

const TEMPLATE_NAME_CHARS = 80;
const TEMPLATE_SECTION_TITLE_CHARS = 80;
const FREE_PLANS = new Set(["free", "basic"]);
const TRANSCRIPT_REFUSALS_BEFORE_GIVING_UP = 3;
const NO_TRANSCRIPT: GranolaTranscript = { text: "", recorder: null };

function fromRow(row: ImportRow): GranolaImport {
  return {
    granolaEmail: row.granola_email,
    connected: row.token_sealed !== null,
    state: row.state,
    folderIds: row.folder_ids,
    includeUnfiled: row.include_unfiled,
    includeTemplates: row.include_templates,
    total: row.total,
    copied: row.copied,
    error: row.error,
    finishedAt: row.finished_at,
  };
}

async function loadRow(db: Db, userId: string): Promise<ImportRow | null> {
  const result = await db.query<ImportRow>(
    `SELECT granola_email, token_sealed, state, folder_ids, include_unfiled, include_templates, total, copied, error, finished_at
     FROM granola_imports WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0] ?? null;
}

export async function loadGranolaImport(db: Db, userId: string): Promise<GranolaImport | null> {
  const row = await loadRow(db, userId);
  return row ? fromRow(row) : null;
}

export async function saveGranolaLogin(db: Db, userId: string, granolaEmail: string, tokenSealed: string): Promise<void> {
  await db.query(
    `INSERT INTO granola_imports (user_id, granola_email, token_sealed, state)
     VALUES ($1, $2, $3, 'previewing')
     ON CONFLICT (user_id) DO UPDATE SET
       granola_email = EXCLUDED.granola_email,
       token_sealed = EXCLUDED.token_sealed,
       state = CASE WHEN granola_imports.state = 'copying' THEN 'copying' ELSE 'previewing' END,
       error = NULL,
       updated_at = now()`,
    [userId, granolaEmail, tokenSealed],
  );
}

export async function forgetGranola(db: Db, userId: string): Promise<void> {
  await db.query("DELETE FROM granola_imports WHERE user_id = $1 AND state <> 'copying'", [userId]);
}

export async function startGranolaCopy(db: Db, userId: string, selection: GranolaSelection): Promise<boolean> {
  const result = await db.query(
    `UPDATE granola_imports
     SET state = 'copying', folder_ids = $2::text[], include_unfiled = $3, include_templates = $4,
         total = 0, copied = 0, error = NULL, started_at = now(), finished_at = NULL, updated_at = now()
     WHERE user_id = $1 AND token_sealed IS NOT NULL AND state <> 'copying'`,
    [userId, selection.folderIds, selection.includeUnfiled, selection.includeTemplates],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function resumeGranolaCopy(db: Db, userId: string): Promise<boolean> {
  const result = await db.query(
    "UPDATE granola_imports SET state = 'copying', error = NULL, updated_at = now() WHERE user_id = $1 AND state = 'stopped' AND token_sealed IS NOT NULL",
    [userId],
  );
  return (result.rowCount ?? 0) > 0;
}

async function saveProgress(db: Db, userId: string, total: number, copied: number): Promise<void> {
  await db.query("UPDATE granola_imports SET total = $2, copied = $3, updated_at = now() WHERE user_id = $1", [userId, total, copied]);
}

async function stopWith(db: Db, userId: string, error: string, keepToken: boolean): Promise<void> {
  await db.query(
    `UPDATE granola_imports SET state = 'stopped', error = $2, token_sealed = CASE WHEN $3 THEN token_sealed ELSE NULL END, updated_at = now()
     WHERE user_id = $1`,
    [userId, error, keepToken],
  );
}

async function finish(db: Db, userId: string): Promise<void> {
  await db.query(
    "UPDATE granola_imports SET state = 'done', token_sealed = NULL, error = NULL, finished_at = now(), updated_at = now() WHERE user_id = $1",
    [userId],
  );
}

export function clientForUser(pool: pg.Pool, userId: string, tokenSealed: string, deps: GranolaDeps): GranolaClient {
  if (deps.client) return deps.client;
  const fetcher = deps.fetcher ?? fetch;
  const now = deps.now ?? (() => new Date());
  let grant: GranolaGrant | null = unsealGrant(tokenSealed, deps.sealKey);
  const keep = async (renewed: GranolaGrant) => {
    grant = renewed;
    await pool.query("UPDATE granola_imports SET token_sealed = $2, updated_at = now() WHERE user_id = $1 AND token_sealed IS NOT NULL", [
      userId,
      sealGrant(renewed, deps.sealKey),
    ]);
  };
  const session = openGranolaSession(
    async () => {
      if (!grant) throw new GranolaRefusal("revoked", "token-unreadable");
      const renewed = await freshGrant(grant, fetcher, now().getTime());
      if (renewed !== grant) await keep(renewed);
      return renewed.accessToken;
    },
    async () => {
      if (!grant) throw new GranolaRefusal("revoked", "token-unreadable");
      await keep(await refreshGrant(grant, fetcher, now().getTime()));
    },
    fetcher,
  );
  return granolaClient(session, now);
}

function topFolderOf(folders: GranolaFolder[]): (id: string) => string {
  const parents = new Map(folders.map((folder) => [folder.id, folder.parentId]));
  return (id) => {
    const visited = new Set<string>();
    let current = id;
    while (!visited.has(current)) {
      visited.add(current);
      const parent = parents.get(current);
      if (!parent) return current;
      current = parent;
    }
    return current;
  };
}

function topFolderIds(meeting: GranolaListedMeeting, top: (id: string) => string): string[] {
  return [...new Set(meeting.folders.map((folder) => top(folder.id)))];
}

async function copiedExternalIds(db: Db, userId: string, ids: string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const result = await db.query<{ external_id: string }>(
    "SELECT external_id FROM meetings WHERE owner_id = $1 AND source = 'granola' AND external_id = ANY($2::text[])",
    [userId, ids],
  );
  return new Set(result.rows.map((row) => row.external_id));
}

function isFreePlan(plan: string): boolean {
  return FREE_PLANS.has(plan.toLowerCase());
}

function refusedByPlan(error: unknown, freePlan: boolean): error is GranolaToolRefusal {
  return error instanceof GranolaToolRefusal && (error.byPlan || freePlan);
}

async function foldersFor(client: GranolaClient, freePlan: boolean): Promise<GranolaFolder[]> {
  try {
    return await client.folders();
  } catch (error) {
    if (refusedByPlan(error, freePlan)) return [];
    throw error;
  }
}

async function readsTranscripts(client: GranolaClient, meetings: GranolaListedMeeting[], freePlan: boolean): Promise<boolean> {
  let planRefused = false;
  for (const meeting of meetings.slice(0, TRANSCRIPT_REFUSALS_BEFORE_GIVING_UP)) {
    try {
      await client.transcript(meeting.id);
      return true;
    } catch (error) {
      if (error instanceof GranolaMeetingRefusal) continue;
      if (refusedByPlan(error, freePlan)) {
        planRefused = true;
        continue;
      }
      if (!(error instanceof GranolaRefusal) || error.kind === "revoked") throw error;
      console.warn("[aveia] a prévia do Granola não conseguiu testar a transcrição", error.message);
      return true;
    }
  }
  return !planRefused;
}

function transcriptReader(client: GranolaClient, freePlan: boolean): (id: string) => Promise<GranolaTranscript> {
  let delivered = false;
  let refusals = 0;
  return async (id) => {
    if (!delivered && refusals >= TRANSCRIPT_REFUSALS_BEFORE_GIVING_UP) return NO_TRANSCRIPT;
    try {
      const transcript = await client.transcript(id);
      delivered = true;
      return transcript;
    } catch (error) {
      if (error instanceof GranolaMeetingRefusal) {
        console.warn("[aveia] reunião do Granola veio sem transcrição", error.message);
        return NO_TRANSCRIPT;
      }
      if (!refusedByPlan(error, freePlan)) throw error;
      refusals += 1;
      if (!delivered && refusals === TRANSCRIPT_REFUSALS_BEFORE_GIVING_UP) console.warn("[aveia] o Granola não entrega transcrição nesta conta; a cópia segue sem ela", error.message);
      return NO_TRANSCRIPT;
    }
  };
}

export async function readGranolaSnapshot(client: GranolaClient): Promise<GranolaSnapshot> {
  const account = await client.account();
  const freePlan = isFreePlan(account.plan);
  const [folders, meetings, templates] = await Promise.all([foldersFor(client, freePlan), client.meetings(), client.templates()]);
  return { account, folders, meetings, templates, transcripts: await readsTranscripts(client, meetings, freePlan) };
}

export async function buildGranolaPreview(db: Db, userId: string, snapshot: GranolaSnapshot): Promise<GranolaPreview> {
  const { account, folders, meetings, templates, transcripts } = snapshot;
  const top = topFolderOf(folders);
  const titles = new Map(folders.map((folder) => [folder.id, folder.title]));
  const copied = await copiedExternalIds(
    db,
    userId,
    meetings.map((meeting) => meeting.id),
  );
  const counts = new Map<string, number>();
  let unfiled = 0;
  const membership = meetings.map((meeting) => {
    const folderIds = topFolderIds(meeting, top);
    for (const meetingFolder of meeting.folders) if (!titles.has(meetingFolder.id)) titles.set(meetingFolder.id, meetingFolder.title);
    if (folderIds.length === 0) unfiled += 1;
    for (const id of folderIds) counts.set(id, (counts.get(id) ?? 0) + 1);
    return { folderIds, copied: copied.has(meeting.id) };
  });
  const previewFolders = [...counts.entries()]
    .map(([id, count]) => ({
      id,
      title: titles.get(id) ?? "Pasta sem nome",
      subfolders: folders.filter((folder) => folder.id !== id && top(folder.id) === id).map((folder) => folder.title),
      count,
    }))
    .sort((left, right) => right.count - left.count || left.title.localeCompare(right.title, "pt-BR"));
  const dates = meetings.map((meeting) => meeting.meetingAt).filter((value): value is string => Boolean(value)).sort();
  return {
    email: account.email,
    freePlan: isFreePlan(account.plan),
    transcripts,
    total: meetings.length,
    oldest: dates[0] ?? null,
    newest: dates.at(-1) ?? null,
    folders: previewFolders,
    unfiled,
    templates: templates.length,
    meetings: membership,
  };
}

function isSelected(folderIds: string[], selection: GranolaSelection): boolean {
  if (folderIds.length === 0) return selection.includeUnfiled;
  return folderIds.some((id) => selection.folderIds.includes(id));
}

async function insertCopiedMeeting(
  db: Db,
  userId: string,
  ownerName: string,
  note: GranolaNote,
  transcript: GranolaTranscript,
  folderIds: string[],
  now: Date,
): Promise<boolean> {
  const startedAt = note.meetingAt && !Number.isNaN(Date.parse(note.meetingAt)) ? new Date(note.meetingAt) : now;
  const lines = parseTranscriptLines(transcript.text, transcript.recorder ?? ownerName);
  const lastOffset = lines.reduce((latest, line) => Math.max(latest, line.offsetSeconds ?? 0), 0);
  const endedAt = new Date(startedAt.getTime() + lastOffset * 1000);
  const id = newMeetingId();
  const { wrapped, cipher } = await newMeetingContent(id);
  const inserted = await db.query<{ id: string }>(
    `INSERT INTO meetings (id, owner_id, title, state, source, audio_sources, visibility, share_transcript,
                           started_at, ended_at, seconds, last_beat_at, ended_reason, external_id, content_key)
     VALUES ($1, $2, $3, 'ready', 'granola', '{}', 'private', true, $4, $5, $6, $5, 'stopped', $7, $8)
     ON CONFLICT (owner_id, source, external_id) WHERE external_id IS NOT NULL DO NOTHING
     RETURNING id`,
    [id, userId, cipher.seal(note.title.trim().slice(0, LIMITS.titleChars)), startedAt, endedAt, lastOffset, note.id, wrapped],
  );
  if (inserted.rows.length === 0) return false;
  if (lines.length > 0) {
    await db.query(
      `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text)
       SELECT $1, line.key, line.at, line.source, line.speaker, line.text
       FROM unnest($2::text[], $3::timestamptz[], $4::text[], $5::text[], $6::text[]) AS line(key, at, source, speaker, text)`,
      [
        id,
        lines.map((_, index) => `granola-${index}`),
        lines.map((line, index) => new Date(startedAt.getTime() + (line.offsetSeconds ?? 0) * 1000 + index)),
        lines.map((line) => line.source),
        lines.map((line) => cipher.label(line.speaker)),
        lines.map((line) => cipher.seal(line.text)),
      ],
    );
  }
  const generated = summaryToNotes(note.summary);
  await db.query("INSERT INTO notes (meeting_id, my_notes, generated, generated_at) VALUES ($1, $2, $3::jsonb, $4)", [
    id,
    cipher.seal(note.privateNotes.slice(0, LIMITS.myNotesChars)),
    generated ? sealGeneratedNotes(cipher, generated) : null,
    generated ? endedAt : null,
  ]);
  if (folderIds.length > 0) {
    await db.query(
      "INSERT INTO personal_folder_meetings (folder_id, meeting_id) SELECT folder_id, $2 FROM unnest($1::uuid[]) AS folder_id ON CONFLICT DO NOTHING",
      [folderIds, id],
    );
  }
  return true;
}

async function copyTemplates(pool: pg.Pool, userId: string, client: GranolaClient): Promise<string[]> {
  const templates = await client.templates();
  if (templates.length === 0) return [];
  const existing = await pool.query<{ name: string }>("SELECT name FROM templates WHERE owner_id = $1 AND deleted_at IS NULL", [userId]);
  const names = new Set(existing.rows.map((row) => row.name.trim().toLowerCase()));
  const created: string[] = [];
  for (const template of templates) {
    const name = template.title.slice(0, TEMPLATE_NAME_CHARS).trim();
    if (names.has(name.toLowerCase())) continue;
    const id = await createTemplate(pool, userId, {
      name,
      context: template.description.slice(0, LIMITS.templateContextChars),
      sections: template.sections.slice(0, LIMITS.templateSections).map((title) => ({ title: title.slice(0, TEMPLATE_SECTION_TITLE_CHARS), instruction: "" })),
      titleKeywords: [],
      folderId: null,
      thermometer: false,
    });
    names.add(name.toLowerCase());
    created.push(id);
  }
  return created;
}

async function stillCopying(db: Db, userId: string): Promise<boolean> {
  const result = await db.query<{ state: string }>("SELECT state FROM granola_imports WHERE user_id = $1", [userId]);
  return result.rows[0]?.state === "copying";
}

export async function pauseGranolaCopy(db: Db, userId: string): Promise<boolean> {
  const result = await db.query("UPDATE granola_imports SET state = 'stopped', error = 'paused', updated_at = now() WHERE user_id = $1 AND state = 'copying'", [userId]);
  return (result.rowCount ?? 0) > 0;
}

type GranolaRun = { runAgain: boolean };

type GlobalWithGranolaRuns = typeof globalThis & { aveiaGranolaRuns?: Map<string, GranolaRun> };

function runningCopies(): Map<string, GranolaRun> {
  const holder = globalThis as GlobalWithGranolaRuns;
  if (!holder.aveiaGranolaRuns) holder.aveiaGranolaRuns = new Map();
  return holder.aveiaGranolaRuns;
}

export async function runGranolaCopy(pool: pg.Pool, userId: string, deps: GranolaDeps): Promise<void> {
  const running = runningCopies();
  const current = running.get(userId);
  if (current) {
    current.runAgain = true;
    return;
  }
  const run: GranolaRun = { runAgain: false };
  running.set(userId, run);
  try {
    const row = await loadRow(pool, userId);
    if (!row || row.state !== "copying" || !row.token_sealed) return;
    const owner = await pool.query<{ name: string }>("SELECT name FROM users WHERE id = $1", [userId]);
    const ownerName = owner.rows[0]?.name ?? "";
    const now = deps.now ?? (() => new Date());
    const client = clientForUser(pool, userId, row.token_sealed, deps);
    const selection: GranolaSelection = { folderIds: row.folder_ids, includeUnfiled: row.include_unfiled, includeTemplates: row.include_templates };
    try {
      const freePlan = isFreePlan((await client.account()).plan);
      const readTranscript = transcriptReader(client, freePlan);
      const [folders, listed] = await Promise.all([foldersFor(client, freePlan), client.meetings()]);
      const top = topFolderOf(folders);
      const titles = new Map(folders.map((folder) => [folder.id, folder.title]));
      const chosen = listed.filter((meeting) => isSelected(topFolderIds(meeting, top), selection));
      const done = await copiedExternalIds(
        pool,
        userId,
        chosen.map((meeting) => meeting.id),
      );
      let copied = done.size;
      await saveProgress(pool, userId, chosen.length, copied);
      const aveiaFolders = new Map<string, string>();
      for (const folderId of selection.folderIds) {
        if (!chosen.some((meeting) => topFolderIds(meeting, top).includes(folderId))) continue;
        const title = titles.get(folderId) ?? chosen.flatMap((meeting) => meeting.folders).find((folder) => folder.id === folderId)?.title ?? "";
        if (!title.trim()) continue;
        aveiaFolders.set(folderId, (await createPersonalFolder(pool, userId, title)).id);
      }
      const missing = chosen.filter((meeting) => !done.has(meeting.id));
      for (let start = 0; start < missing.length; start += NOTES_BATCH_SIZE) {
        if (!(await stillCopying(pool, userId))) return;
        const batch = missing.slice(start, start + NOTES_BATCH_SIZE);
        const notes = await client.notes(batch.map((meeting) => meeting.id));
        for (const note of notes) {
          if (!(await stillCopying(pool, userId))) {
            await saveProgress(pool, userId, chosen.length, copied);
            return;
          }
          const listedMeeting = batch.find((meeting) => meeting.id === note.id);
          const folderIds = (listedMeeting ? topFolderIds(listedMeeting, top) : [])
            .map((id) => aveiaFolders.get(id))
            .filter((id): id is string => Boolean(id));
          const transcript = await readTranscript(note.id);
          const inserted = await withTransaction(pool, (db) => insertCopiedMeeting(db, userId, ownerName, note, transcript, folderIds, now()));
          if (inserted) copied += 1;
        }
        await saveProgress(pool, userId, chosen.length, copied);
      }
      if (!(await stillCopying(pool, userId))) return;
      if (selection.includeTemplates) await rememberGranolaTemplates(pool, userId, await copyTemplates(pool, userId, client));
      await finish(pool, userId);
      await dismissGranolaNotice(pool, userId);
    } catch (error) {
      if (error instanceof GranolaRefusal) {
        if (error instanceof GranolaToolRefusal) console.warn("[aveia] cópia do Granola parou numa tool recusada", error.message);
        await stopWith(pool, userId, error.kind === "revoked" ? "revoked" : "unavailable", error.kind !== "revoked");
        return;
      }
      console.error("[aveia] cópia do Granola parou", error instanceof Error ? error.message : error);
      await stopWith(pool, userId, "failed", true);
    }
  } finally {
    running.delete(userId);
    if (run.runAgain) copyGranolaInBackground(pool, userId, deps);
  }
}

export function copyGranolaInBackground(pool: pg.Pool, userId: string, deps: GranolaDeps): void {
  void runGranolaCopy(pool, userId, deps).catch((error: unknown) => {
    console.error("[aveia] cópia do Granola falhou", error instanceof Error ? error.message : error);
  });
}

export async function resumeInterruptedGranolaCopies(pool: pg.Pool, deps: GranolaDeps): Promise<number> {
  const rows = await pool.query<{ user_id: string }>("SELECT user_id FROM granola_imports WHERE state = 'copying' AND token_sealed IS NOT NULL");
  for (const row of rows.rows) copyGranolaInBackground(pool, row.user_id, deps);
  return rows.rows.length;
}

export type GranolaCopyCounts = { meetings: number; folders: number; templates: number; templatesMissingInstructions: number };

export async function countGranolaCopies(pool: pg.Pool, userId: string): Promise<GranolaCopyCounts> {
  const templateIds = await granolaTemplateIds(pool, userId);
  const templates = await pool.query<{ total: number; missing: number }>(
    `SELECT count(*)::int AS total,
            count(*) FILTER (WHERE EXISTS (SELECT 1 FROM jsonb_array_elements(sections) AS section WHERE coalesce(section ->> 'instruction', '') = ''))::int AS missing
     FROM templates WHERE owner_id = $1 AND deleted_at IS NULL AND id::text = ANY($2::text[])`,
    [userId, templateIds],
  );
  const result = await pool.query<{ meetings: number; folders: number }>(
    `SELECT
       (SELECT count(*)::int FROM meetings WHERE owner_id = $1 AND source = 'granola' AND deleted_at IS NULL) AS meetings,
       (SELECT count(DISTINCT pfm.folder_id)::int FROM personal_folder_meetings pfm
          JOIN meetings m ON m.id = pfm.meeting_id
          JOIN personal_folders pf ON pf.id = pfm.folder_id
          WHERE pf.owner_id = $1 AND m.owner_id = $1 AND m.source = 'granola' AND m.deleted_at IS NULL) AS folders`,
    [userId],
  );
  return {
    meetings: result.rows[0]?.meetings ?? 0,
    folders: result.rows[0]?.folders ?? 0,
    templates: templates.rows[0]?.total ?? 0,
    templatesMissingInstructions: templates.rows[0]?.missing ?? 0,
  };
}

export async function removeGranolaCopies(pool: pg.Pool, userId: string): Promise<{ meetings: number; folders: number }> {
  return withTransaction(pool, async (db) => {
    const candidates = await db.query<{ folder_id: string }>(
      `SELECT DISTINCT pfm.folder_id FROM personal_folder_meetings pfm
       JOIN meetings m ON m.id = pfm.meeting_id
       JOIN personal_folders pf ON pf.id = pfm.folder_id
       WHERE pf.owner_id = $1 AND m.owner_id = $1 AND m.source = 'granola' AND m.deleted_at IS NULL`,
      [userId],
    );
    const trashed = await db.query(
      "UPDATE meetings SET deleted_at = now(), updated_at = now(), external_id = NULL WHERE owner_id = $1 AND source = 'granola' AND deleted_at IS NULL",
      [userId],
    );
    const removed = await db.query(
      `DELETE FROM personal_folders pf
       WHERE pf.owner_id = $1 AND pf.id = ANY($2::uuid[])
         AND NOT EXISTS (SELECT 1 FROM personal_folder_meetings pfm JOIN meetings m ON m.id = pfm.meeting_id
                         WHERE pfm.folder_id = pf.id AND m.deleted_at IS NULL)`,
      [userId, candidates.rows.map((row) => row.folder_id)],
    );
    await db.query("DELETE FROM granola_imports WHERE user_id = $1 AND state <> 'copying'", [userId]);
    return { meetings: trashed.rowCount ?? 0, folders: removed.rowCount ?? 0 };
  });
}
