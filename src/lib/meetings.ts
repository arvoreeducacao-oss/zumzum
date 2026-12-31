import { unlink } from "node:fs/promises";
import type { Pool } from "pg";
import { isAdmin } from "./admin";
import { RESUMED_SUMMARY_MARK } from "./summary-runs";
import {
  decideMeetingAccess,
  listableMeetingSql,
  readableMeetingSql,
  readableTranscriptSql,
  type MeetingAccess,
  type MeetingViewer,
  type MeetingVisibility,
} from "./authz";
import { inCallSql, recordedCallSql } from "./call-members";
import { mergeCaptionText, type CaptionLineInput } from "./captions";
import { allowedDomains, LIMITS } from "./config";
import {
  ciphersOfMeetings,
  cipherOfMeeting,
  meetingCipher,
  newMeetingContent,
  openGeneratedNotes,
  readerOf,
  sealGeneratedNotes,
  type ContentCipher,
} from "./content";
import { withTransaction, type Db, type QueryResult } from "./db";
import { dropEchoedMicLines } from "./echo";
import { newMeetingId } from "./ids";
import { participantsOf, type MeetingParticipant } from "./meeting-participants";
import { isSharedWith } from "./meeting-shares";
import type { GeneratedNotes, GeneratedTask } from "./notes/schema";
import { thermometerLevelOf, type ThermometerLevel } from "./notes/thermometer";
import { featuredFolderIds, loadRecentFolderIds } from "./recent-folders";
import { isSealedMeeting } from "./sealed-guard";
import { searchNeedle, textMatches } from "./search-text";

export type MeetingState = "recording" | "summarizing" | "ready" | "summary-failed";
export type MeetingSource = "captions" | "audio" | "app" | "granola";
export type AudioSource = "mic" | "tab";
export type EndReason = "stopped" | "beat-timeout" | "too-long" | "inactivity" | "receiving-app-audio" | "waiting-capture" | "capturing";
export type SummaryStep = "transcribe" | "name-speakers" | "write-note";

export type Meeting = {
  id: string;
  ownerId: string;
  ownerName: string;
  ownerAvatarUrl: string | null;
  title: string;
  state: MeetingState;
  source: MeetingSource;
  audioSources: AudioSource[];
  visibility: MeetingVisibility;
  folderId: string | null;
  folderName: string | null;
  onEndFolderId: string | null;
  shareTranscript: boolean;
  templateId: string | null;
  extRoomId: string | null;
  startedAt: Date;
  endedAt: Date | null;
  seconds: number;
  segmentStartedAt: Date | null;
  resumedAt: Date[];
  lastBeatAt: Date | null;
  captionsOffAt: Date | null;
  endedReason: string | null;
  summaryError: string | null;
  summaryStep: SummaryStep | null;
  captureOf: string | null;
  mergedInto: string | null;
  deletedAt: Date | null;
};

type MeetingRow = {
  id: string;
  owner_id: string;
  owner_name: string;
  owner_avatar_url: string | null;
  title: string;
  state: MeetingState;
  source: MeetingSource;
  audio_sources: AudioSource[];
  visibility: MeetingVisibility;
  folder_id: string | null;
  folder_name: string | null;
  on_end_folder_id: string | null;
  share_transcript: boolean;
  template_id: string | null;
  ext_room_id: string | null;
  started_at: Date;
  ended_at: Date | null;
  seconds: number;
  segment_started_at: Date | null;
  resumed_at: Date[] | null;
  last_beat_at: Date | null;
  captions_off_at: Date | null;
  ended_reason: string | null;
  summary_error: string | null;
  summary_step: SummaryStep | null;
  capture_of: string | null;
  merged_into: string | null;
  deleted_at: Date | null;
  content_key: string | null;
};

const MEETING_SELECT = `
  SELECT m.id, m.owner_id, u.name AS owner_name, u.avatar_url AS owner_avatar_url, m.title, m.state, m.source, m.audio_sources,
         m.visibility, m.folder_id, f.name AS folder_name, m.on_end_folder_id, m.share_transcript,
         m.template_id, m.ext_room_id, m.started_at, m.ended_at, m.seconds, m.segment_started_at, m.resumed_at, m.last_beat_at,
         m.captions_off_at, m.ended_reason, m.summary_error, m.summary_step, m.capture_of, m.merged_into, m.deleted_at, m.content_key
  FROM meetings m
  JOIN users u ON u.id = m.owner_id
  LEFT JOIN folders f ON f.id = m.folder_id`;

function toMeeting(row: MeetingRow, cipher: ContentCipher): Meeting {
  return {
    id: row.id,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    ownerAvatarUrl: row.owner_avatar_url,
    title: cipher.open(row.title),
    state: row.state,
    source: row.source,
    audioSources: row.audio_sources ?? [],
    visibility: row.visibility,
    folderId: row.folder_id,
    folderName: row.folder_name,
    onEndFolderId: row.on_end_folder_id,
    shareTranscript: row.share_transcript,
    templateId: row.template_id,
    extRoomId: row.ext_room_id,
    startedAt: row.started_at,
    endedAt: row.ended_at,
    seconds: row.seconds,
    segmentStartedAt: row.segment_started_at,
    resumedAt: row.resumed_at ?? [],
    lastBeatAt: row.last_beat_at,
    captionsOffAt: row.captions_off_at,
    endedReason: row.ended_reason,
    summaryError: row.summary_error,
    summaryStep: row.summary_step,
    captureOf: row.capture_of,
    mergedInto: row.merged_into,
    deletedAt: row.deleted_at,
  };
}

export async function loadMeetingWithoutAccessCheck(db: Db, id: string): Promise<Meeting | null> {
  const result = await db.query<MeetingRow>(`${MEETING_SELECT} WHERE m.id = $1`, [id]);
  const row = result.rows[0];
  return row ? toMeeting(row, await cipherOfMeeting(row.id, row.content_key)) : null;
}

export async function isActiveFolderMember(db: Db, folderId: string, userId: string): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM folder_members fm
     JOIN folders f ON f.id = fm.folder_id
     WHERE fm.folder_id = $1 AND fm.user_id = $2 AND fm.removed_at IS NULL AND f.deleted_at IS NULL`,
    [folderId, userId],
  );
  return result.rows.length > 0;
}

export async function canSeeFolder(db: Db, folderId: string, userId: string, viewerIsAdmin = false): Promise<boolean> {
  const result = await db.query(
    `SELECT 1 FROM folders f
     WHERE f.id = $1 AND f.deleted_at IS NULL
       AND ($3 OR f.is_public OR EXISTS (
         SELECT 1 FROM folder_members fm WHERE fm.folder_id = f.id AND fm.user_id = $2 AND fm.removed_at IS NULL
       ))`,
    [folderId, userId, viewerIsAdmin],
  );
  return result.rows.length > 0;
}

export type MeetingForViewer = { meeting: Meeting; access: MeetingAccess };

export async function inCall(db: Db, meetingId: string, userId: string): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM meetings m WHERE m.id = $1 AND ${inCallSql("m", "$2::uuid")}`, [meetingId, userId]);
  return result.rows.length > 0;
}

export async function readMeetingAs(
  db: Db,
  id: string,
  viewer: MeetingViewer | null,
  domains: string[] = allowedDomains(),
): Promise<MeetingForViewer | null> {
  if (!viewer) return null;
  const meeting = await loadMeetingWithoutAccessCheck(db, id);
  if (!meeting) return null;
  const viewerSeesMeetingFolder =
    meeting.folderId !== null && meeting.ownerId !== viewer.id
      ? await canSeeFolder(db, meeting.folderId, viewer.id, isAdmin(viewer.email))
      : false;
  const viewerIsSharedPerson =
    meeting.visibility === "people" && meeting.ownerId !== viewer.id && !meeting.deletedAt ? await isSharedWith(db, meeting.id, viewer.email) : false;
  const viewerInCall = viewerIsSharedPerson ? await inCall(db, meeting.id, viewer.id) : false;
  const access = decideMeetingAccess({
    meeting,
    viewer,
    viewerSeesMeetingFolder,
    viewerIsSharedPerson,
    viewerInCall,
    allowedDomains: domains,
  });
  if (!access.canRead) return null;
  return { meeting, access };
}

export type TranscriptLine = {
  key: string;
  at: string;
  source: "caption" | "mic" | "tab" | "chat";
  speaker: string;
  text: string;
  updatedAt: string;
};

type TranscriptRow = {
  key: string;
  at: Date;
  source: "caption" | "mic" | "tab" | "chat";
  speaker: string;
  text: string;
  updated_at: Date;
};

function toTranscriptLine(row: TranscriptRow, cipher: ContentCipher): TranscriptLine {
  return {
    key: row.key,
    at: row.at.toISOString(),
    source: row.source,
    speaker: cipher.open(row.speaker),
    text: cipher.open(row.text),
    updatedAt: row.updated_at.toISOString(),
  };
}

export async function listTranscriptLines(
  db: Db,
  meetingId: string,
  updatedAfter: Date | null = null,
): Promise<TranscriptLine[]> {
  const result = await db.query<TranscriptRow>(
    `SELECT key, at, source, speaker, text, updated_at FROM transcript_lines
     WHERE meeting_id = $1 AND ($2::timestamptz IS NULL OR updated_at > $2)
     ORDER BY at, id`,
    [meetingId, updatedAfter],
  );
  const cipher = await meetingCipher(db, meetingId);
  return result.rows.map((row) => toTranscriptLine(row, cipher));
}

export type TranscriptPage = { total: number; lines: TranscriptLine[] };

export async function listTranscriptPage(
  db: Db,
  meetingId: string,
  offset: number,
  limit: number,
): Promise<TranscriptPage> {
  const total = await db.query<{ total: number }>(
    "SELECT count(*)::int AS total FROM transcript_lines WHERE meeting_id = $1",
    [meetingId],
  );
  const result = await db.query<TranscriptRow>(
    `SELECT key, at, source, speaker, text, updated_at FROM transcript_lines
     WHERE meeting_id = $1
     ORDER BY at, id
     OFFSET $2 LIMIT $3`,
    [meetingId, Math.max(offset, 0), Math.max(limit, 1)],
  );
  const cipher = await meetingCipher(db, meetingId);
  return { total: total.rows[0]?.total ?? 0, lines: result.rows.map((row) => toTranscriptLine(row, cipher)) };
}

export type TranscriptHit = {
  meetingId: string;
  meetingTitle: string;
  meetingStartedAt: Date;
  at: Date;
  speaker: string;
  text: string;
};

const SEARCH_MEETINGS_PER_PAGE = 50;
const SEARCH_LINE_GROUP = 5;

type SearchLineRow = { meeting_id: string; at: Date; speaker: string; text: string };

async function searchableLines(db: Db, meetingIds: string[], pattern: string): Promise<Map<string, SearchLineRow[]>> {
  const byMeeting = new Map<string, SearchLineRow[]>();
  if (meetingIds.length === 0) return byMeeting;
  const result = await db.query<SearchLineRow>(
    `SELECT tl.meeting_id, tl.at, tl.speaker, tl.text
     FROM transcript_lines tl
     JOIN meetings m ON m.id = tl.meeting_id
     WHERE tl.meeting_id = ANY($1::text[]) AND (m.content_key IS NOT NULL OR tl.text ILIKE $2)
     ORDER BY tl.at, tl.id`,
    [meetingIds, pattern],
  );
  for (const row of result.rows) byMeeting.set(row.meeting_id, [...(byMeeting.get(row.meeting_id) ?? []), row]);
  return byMeeting;
}

export async function searchTranscriptLinesForViewer(
  db: Db,
  viewer: MeetingViewer,
  searchTerm: string,
  limit: number,
): Promise<TranscriptHit[]> {
  const term = searchTerm.trim().slice(0, 200);
  if (!term) return [];
  const wanted = Math.max(limit, 1);
  const pattern = `%${escapeLike(term)}%`;
  const needle = searchNeedle(term);
  const hits: TranscriptHit[] = [];
  let before: MeetingListCursor | null = null;
  for (;;) {
    const meetings: QueryResult<{ id: string; title: string; started_at: Date; started_at_micros: number; content_key: string | null }> = await db.query(
      `SELECT m.id, m.title, m.started_at, m.content_key, (EXTRACT(EPOCH FROM m.started_at) * 1000000)::bigint AS started_at_micros
       FROM meetings m
       WHERE ${listableMeetingSql("$1", isAdmin(viewer.email))} AND ${readableTranscriptSql("$1")}
         AND (m.content_key IS NOT NULL OR EXISTS (SELECT 1 FROM transcript_lines tl WHERE tl.meeting_id = m.id AND tl.text ILIKE $2))
         AND ($3::bigint IS NULL OR (m.started_at, m.id) < ('epoch'::timestamptz + $3::bigint * interval '1 microsecond', $4::text))
       ORDER BY m.started_at DESC, m.id DESC
       LIMIT $5`,
      [viewer.id, pattern, before?.startedAtMicros ?? null, before?.id ?? "", SEARCH_MEETINGS_PER_PAGE],
    );
    if (meetings.rows.length === 0) return hits;
    const ciphers = await ciphersOfMeetings(meetings.rows);
    for (let start = 0; start < meetings.rows.length; start += SEARCH_LINE_GROUP) {
      const group = meetings.rows.slice(start, start + SEARCH_LINE_GROUP);
      const lines = await searchableLines(
        db,
        group.map((meeting) => meeting.id),
        pattern,
      );
      for (const meeting of group) {
        const cipher = readerOf(ciphers, meeting.id);
        for (const line of lines.get(meeting.id) ?? []) {
          const text = cipher.open(line.text);
          if (meeting.content_key && !textMatches(text, needle)) continue;
          hits.push({
            meetingId: meeting.id,
            meetingTitle: cipher.open(meeting.title),
            meetingStartedAt: meeting.started_at,
            at: line.at,
            speaker: cipher.open(line.speaker),
            text,
          });
          if (hits.length >= wanted) return hits;
        }
      }
    }
    if (meetings.rows.length < SEARCH_MEETINGS_PER_PAGE) return hits;
    const last = meetings.rows[meetings.rows.length - 1]!;
    before = { startedAtMicros: last.started_at_micros, id: last.id };
  }
}

export type UpsertCaptionResult = { inserted: number; updated: number; unchanged: number };

export async function upsertCaptionLines(
  pool: Pool,
  meetingId: string,
  lines: CaptionLineInput[],
): Promise<UpsertCaptionResult> {
  const outcome: UpsertCaptionResult = { inserted: 0, updated: 0, unchanged: 0 };
  if (lines.length === 0) return outcome;
  await withTransaction(pool, async (db) => {
    const locked = await db.query<{ content_key: string | null }>("SELECT content_key FROM meetings WHERE id = $1 FOR UPDATE", [meetingId]);
    const cipher = await cipherOfMeeting(meetingId, locked.rows[0]?.content_key);
    const keys = lines.map((line) => line.key);
    const existing = await db.query<{ key: string; text: string; speaker: string }>(
      "SELECT key, text, speaker FROM transcript_lines WHERE meeting_id = $1 AND key = ANY($2::text[])",
      [meetingId, keys],
    );
    const existingByKey = new Map(existing.rows.map((row) => [row.key, { key: row.key, text: cipher.open(row.text), speaker: cipher.open(row.speaker) }]));
    for (const line of lines) {
      const previous = existingByKey.get(line.key);
      if (!previous) {
        await db.query(
          `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text)
           VALUES ($1, $2, to_timestamp($3::double precision / 1000), 'caption', $4, $5)
           ON CONFLICT (meeting_id, key) DO NOTHING`,
          [meetingId, line.key, line.seenAt, cipher.label(line.speaker), cipher.seal(line.text)],
        );
        outcome.inserted += 1;
        continue;
      }
      const mergedText = mergeCaptionText(previous.text, line.text);
      const mergedSpeaker = line.speaker || previous.speaker;
      if (mergedText === previous.text && mergedSpeaker === previous.speaker) {
        outcome.unchanged += 1;
        continue;
      }
      await db.query(
        `UPDATE transcript_lines SET text = $3, speaker = $4, updated_at = now()
         WHERE meeting_id = $1 AND key = $2`,
        [meetingId, line.key, cipher.seal(mergedText), cipher.label(mergedSpeaker)],
      );
      outcome.updated += 1;
    }
  });
  return outcome;
}

export async function createMeeting(
  db: Db,
  input: {
    ownerId: string;
    title: string;
    source: MeetingSource;
    audioSources?: AudioSource[];
    onEndFolderId?: string | null;
    extRoomId?: string | null;
    now?: Date;
  },
): Promise<string> {
  const id = newMeetingId();
  const now = input.now ?? new Date();
  const content = await newMeetingContent(id);
  await db.query(
    `INSERT INTO meetings (id, owner_id, title, source, audio_sources, on_end_folder_id, ext_room_id,
                           started_at, last_beat_at, content_key)
     VALUES ($1, $2, $3, $4, $5::text[], $6, $7, $8, $8, $9)`,
    [
      id,
      input.ownerId,
      content.cipher.seal(input.title.slice(0, LIMITS.titleChars)),
      input.source,
      input.audioSources ?? [],
      input.onEndFolderId ?? null,
      input.extRoomId ?? null,
      now,
      content.wrapped,
    ],
  );
  await db.query("INSERT INTO notes (meeting_id) VALUES ($1) ON CONFLICT DO NOTHING", [id]);
  return id;
}

const OWNER_STILL_IN_END_FOLDER_SQL = `(
  on_end_folder_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM folder_members fm JOIN folders f ON f.id = fm.folder_id
    WHERE fm.folder_id = meetings.on_end_folder_id AND fm.user_id = meetings.owner_id
      AND fm.removed_at IS NULL AND f.deleted_at IS NULL
  )
)`;

export async function endMeeting(
  db: Db,
  id: string,
  reason: EndReason,
  now: Date = new Date(),
  options: { idleBefore?: Date } = {},
): Promise<boolean> {
  const result = await db.query(
    `UPDATE meetings SET
       state = 'summarizing',
       ended_at = $2,
       seconds = seconds + GREATEST(EXTRACT(EPOCH FROM ($2::timestamptz - COALESCE(segment_started_at, started_at)))::int, 0),
       ended_reason = $3,
       summary_step = NULL,
       visibility = CASE WHEN ${OWNER_STILL_IN_END_FOLDER_SQL} THEN 'folder' ELSE visibility END,
       folder_id = CASE WHEN ${OWNER_STILL_IN_END_FOLDER_SQL} THEN on_end_folder_id ELSE folder_id END,
       updated_at = now()
     WHERE id = $1 AND state = 'recording'
       AND ($4::timestamptz IS NULL OR GREATEST(COALESCE(last_beat_at, started_at), COALESCE(segment_started_at, started_at)) < $4::timestamptz)`,
    [id, now, reason, options.idleBefore ?? null],
  );
  return (result.rowCount ?? 0) > 0;
}

export function isReceivingAppAudio(meeting: { state: MeetingState; endedReason: string | null }): boolean {
  return meeting.state === "summarizing" && meeting.endedReason === "receiving-app-audio";
}

export async function claimAppAudioDone(db: Db, id: string, reason: "stopped" | "inactivity" = "stopped"): Promise<boolean> {
  const result = await db.query(
    "UPDATE meetings SET ended_reason = $2, updated_at = now() WHERE id = $1 AND state = 'summarizing' AND ended_reason = 'receiving-app-audio'",
    [id, reason],
  );
  return (result.rowCount ?? 0) > 0;
}

export async function markAudioArrived(db: Db, id: string): Promise<void> {
  await db.query(
    `UPDATE meetings SET
       last_beat_at = CASE WHEN state = 'recording' THEN now() ELSE last_beat_at END,
       updated_at = CASE WHEN ended_reason = 'receiving-app-audio' THEN now() ELSE updated_at END
     WHERE id = $1 AND (state = 'recording' OR ended_reason = 'receiving-app-audio')`,
    [id],
  );
}

export async function setMeetingState(
  db: Db,
  id: string,
  state: Exclude<MeetingState, "recording">,
  summaryError: string | null,
): Promise<void> {
  await db.query(
    "UPDATE meetings SET state = $2, summary_error = $3, summary_step = NULL, updated_at = now() WHERE id = $1 AND state <> 'recording'",
    [id, state, summaryError],
  );
}

export async function markSummarizing(db: Db, id: string): Promise<void> {
  await db.query(
    `UPDATE meetings SET state = 'summarizing',
       summary_error = CASE WHEN summary_error = $2 THEN summary_error ELSE NULL END,
       updated_at = now()
     WHERE id = $1 AND state <> 'recording'`,
    [id, RESUMED_SUMMARY_MARK],
  );
}

export async function setSummaryStep(db: Db, id: string, step: SummaryStep): Promise<void> {
  await db.query("UPDATE meetings SET summary_step = $2, updated_at = now() WHERE id = $1 AND state = 'summarizing'", [id, step]);
}

export async function renewSummarizing(db: Db, id: string): Promise<void> {
  await db.query("UPDATE meetings SET updated_at = now() WHERE id = $1 AND state = 'summarizing'", [id]);
}

export async function updateMeetingFields(
  db: Db,
  id: string,
  fields: { title?: string; onEndFolderId?: string | null; templateId?: string | null },
): Promise<void> {
  if (fields.title !== undefined && !(await isSealedMeeting(db, id))) {
    const cipher = await meetingCipher(db, id);
    await db.query("UPDATE meetings SET title = $2, updated_at = now() WHERE id = $1", [
      id,
      cipher.seal(fields.title.slice(0, LIMITS.titleChars)),
    ]);
  }
  if (fields.onEndFolderId !== undefined) {
    await db.query("UPDATE meetings SET on_end_folder_id = $2, updated_at = now() WHERE id = $1", [
      id,
      fields.onEndFolderId,
    ]);
  }
  if (fields.templateId !== undefined) {
    await db.query("UPDATE meetings SET template_id = $2, updated_at = now() WHERE id = $1", [
      id,
      fields.templateId,
    ]);
  }
}

export async function addAudioSource(db: Db, id: string, source: AudioSource): Promise<AudioSource[]> {
  const result = await db.query<{ audio_sources: AudioSource[] }>(
    `UPDATE meetings
     SET audio_sources = CASE WHEN $2::text = ANY(audio_sources) THEN audio_sources ELSE array_append(audio_sources, $2::text) END,
         updated_at = CASE WHEN $2::text = ANY(audio_sources) THEN updated_at ELSE now() END
     WHERE id = $1
     RETURNING audio_sources`,
    [id, source],
  );
  return result.rows[0]?.audio_sources ?? [source];
}

export async function setMeetingSharing(
  db: Db,
  id: string,
  sharing: { visibility: MeetingVisibility; folderId: string | null; shareTranscript: boolean; emails?: string[]; sharedBy?: string | null },
): Promise<void> {
  const emails = sharing.visibility === "people" ? (sharing.emails ?? []) : [];
  await db.query(
    `WITH changed AS (
       UPDATE meetings SET visibility = $2, folder_id = $3, share_transcript = $4, updated_at = now()
       WHERE id = $1
       RETURNING id
     ), dropped AS (
       DELETE FROM meeting_shares WHERE meeting_id = $1 AND NOT (email = ANY($5::text[]))
     )
     INSERT INTO meeting_shares (meeting_id, email, shared_by)
     SELECT changed.id, chosen.email, $6 FROM changed, unnest($5::text[]) AS chosen(email)
     ON CONFLICT (meeting_id, email) DO NOTHING`,
    [id, sharing.visibility, sharing.visibility === "folder" ? sharing.folderId : null, sharing.shareTranscript, emails, sharing.sharedBy ?? null],
  );
}

export async function moveMeetingToTrash(db: Db, id: string): Promise<void> {
  await db.query("UPDATE meetings SET deleted_at = now(), updated_at = now() WHERE id = $1 AND deleted_at IS NULL", [id]);
}

export async function restoreMeetingFromTrash(db: Db, id: string): Promise<void> {
  await db.query("UPDATE meetings SET deleted_at = NULL, updated_at = now() WHERE id = $1 AND merged_into IS NULL", [id]);
}

export type NoteRecord = {
  myNotes: string;
  generated: GeneratedNotes | null;
  templateId: string | null;
  generatedAt: string | null;
};

export async function loadNote(db: Db, meetingId: string): Promise<NoteRecord> {
  const result = await db.query<{
    my_notes: string;
    generated: GeneratedNotes | null;
    template_id: string | null;
    generated_at: Date | null;
  }>("SELECT my_notes, generated, template_id, generated_at FROM notes WHERE meeting_id = $1", [meetingId]);
  const row = result.rows[0];
  if (!row) return { myNotes: "", generated: null, templateId: null, generatedAt: null };
  const cipher = await meetingCipher(db, meetingId);
  return {
    myNotes: cipher.open(row.my_notes),
    generated: openGeneratedNotes(cipher, row.generated),
    templateId: row.template_id,
    generatedAt: row.generated_at ? row.generated_at.toISOString() : null,
  };
}

export async function saveMyNotes(db: Db, meetingId: string, myNotes: string): Promise<void> {
  const text = myNotes.slice(0, LIMITS.myNotesChars);
  const cipher = await meetingCipher(db, meetingId);
  if (cipher.sealed) {
    const current = await db.query<{ my_notes: string }>("SELECT my_notes FROM notes WHERE meeting_id = $1", [meetingId]);
    const stored = current.rows[0];
    if (stored && cipher.open(stored.my_notes) === text) return;
  }
  await db.query(
    `INSERT INTO notes (meeting_id, my_notes) VALUES ($1, $2)
     ON CONFLICT (meeting_id) DO UPDATE SET my_notes = EXCLUDED.my_notes, updated_at = now()
     WHERE notes.my_notes IS DISTINCT FROM EXCLUDED.my_notes`,
    [meetingId, cipher.seal(text)],
  );
}

export async function saveGeneratedNotes(
  db: Db,
  meetingId: string,
  generated: GeneratedNotes,
  templateId: string | null,
): Promise<void> {
  const cipher = await meetingCipher(db, meetingId);
  await db.query(
    `INSERT INTO notes (meeting_id, generated, template_id, generated_at)
     VALUES ($1, $2::jsonb, $3, now())
     ON CONFLICT (meeting_id) DO UPDATE SET
       generated = EXCLUDED.generated,
       template_id = EXCLUDED.template_id,
       generated_at = now(),
       updated_at = now()`,
    [meetingId, sealGeneratedNotes(cipher, generated), templateId],
  );
}

export type MeetingListScope =
  | { kind: "all" }
  | { kind: "mine" }
  | { kind: "shared" }
  | { kind: "folder"; folderId: string }
  | { kind: "personal-folder"; folderId: string }
  | { kind: "trash" };

export type MeetingListItem = {
  id: string;
  title: string;
  state: MeetingState;
  summaryError: string | null;
  endedReason: string | null;
  summaryStep: SummaryStep | null;
  captureOf: string | null;
  source: MeetingSource;
  audioSources: AudioSource[];
  visibility: MeetingVisibility;
  folderId: string | null;
  folderName: string | null;
  ownerId: string;
  ownerName: string;
  startedAt: string;
  startedAtMicros: number;
  seconds: number;
  speakers: string[];
  participants: MeetingParticipant[];
  sectionCounts: { title: string; count: number }[];
  hasSummary: boolean;
  summary: string;
  templateId: string | null;
  templateName: string | null;
  thermometer: ThermometerLevel | null;
  sealed: boolean;
  inCall: boolean;
  recorded: boolean;
};

export type MeetingListCursor = { startedAtMicros: number; id: string };

export type MeetingListFilters = {
  folderId?: string;
  templateIds?: string[];
  templateName?: string;
  since?: Date;
  until?: Date;
  before?: MeetingListCursor;
};

type ListRow = {
  id: string;
  sealed: boolean;
  in_call: boolean;
  recorded: boolean;
  title: string;
  state: MeetingState;
  summary_error: string | null;
  ended_reason: string | null;
  summary_step: SummaryStep | null;
  capture_of: string | null;
  source: MeetingSource;
  audio_sources: AudioSource[];
  visibility: MeetingVisibility;
  folder_id: string | null;
  folder_name: string | null;
  owner_id: string;
  owner_name: string;
  owner_email: string;
  owner_avatar_url: string | null;
  share_transcript: boolean;
  started_at: Date;
  started_at_micros: number;
  seconds: number;
  speakers: string[] | null;
  generated: unknown;
  template_id: string | null;
  template_name: string | null;
  content_key: string | null;
  my_notes: string | null;
};

export function escapeLike(term: string): string {
  return term.replace(/[\\%_]/g, (match) => `\\${match}`);
}

export type MeetingTextMatch = {
  inTitle: boolean;
  sectionText: string | null;
  summaryText: string | null;
  myNotesText: string | null;
  line: { speaker: string; text: string } | null;
};

export type MeetingListResult = { items: MeetingListItem[]; matches: Map<string, MeetingTextMatch>; tasks: Map<string, GeneratedTask[]> };

const SEARCH_LIST_PAGE = 200;
const SEARCH_LINE_MEETINGS = 20;

function hasTextMatch(match: MeetingTextMatch): boolean {
  return match.inTitle || match.sectionText !== null || match.summaryText !== null || match.myNotesText !== null || match.line !== null;
}

function firstSectionMatch(generated: GeneratedNotes | null, needle: string): string | null {
  for (const section of generated?.sections ?? []) {
    for (const item of section.items ?? []) {
      if (textMatches(item.text, needle)) return item.text;
    }
  }
  return null;
}

async function matchListRows(
  db: Db,
  rows: ListRow[],
  ciphers: Map<string, ContentCipher>,
  viewerId: string,
  pattern: string,
  needle: string,
): Promise<Map<string, MeetingTextMatch>> {
  const found = new Map<string, MeetingTextMatch>();
  const needLines: string[] = [];
  for (const row of rows) {
    const cipher = readerOf(ciphers, row.id);
    const generated = openGeneratedNotes(cipher, row.generated);
    const ownerNotes = row.owner_id === viewerId && row.my_notes ? cipher.open(row.my_notes) : null;
    const match: MeetingTextMatch = {
      inTitle: textMatches(cipher.open(row.title), needle),
      sectionText: firstSectionMatch(generated, needle),
      summaryText: generated && textMatches(generated.summary, needle) ? generated.summary : null,
      myNotesText: ownerNotes && textMatches(ownerNotes, needle) ? ownerNotes : null,
      line: null,
    };
    found.set(row.id, match);
    if (!hasTextMatch(match) && (row.owner_id === viewerId || row.share_transcript)) needLines.push(row.id);
  }
  for (let start = 0; start < needLines.length; start += SEARCH_LINE_MEETINGS) {
    const chunk = needLines.slice(start, start + SEARCH_LINE_MEETINGS);
    const lines = await searchableLines(db, chunk, pattern);
    for (const id of chunk) {
      const cipher = readerOf(ciphers, id);
      const match = found.get(id)!;
      for (const line of lines.get(id) ?? []) {
        const text = cipher.open(line.text);
        if (!textMatches(text, needle)) continue;
        match.line = { speaker: cipher.open(line.speaker), text };
        break;
      }
    }
  }
  for (const [id, match] of found) if (!hasTextMatch(match)) found.delete(id);
  return found;
}

export async function listMeetingsForViewer(
  db: Db,
  viewer: MeetingViewer,
  scope: MeetingListScope,
  searchTerm: string = "",
  limit: number = 200,
  filters: MeetingListFilters = {},
): Promise<MeetingListItem[]> {
  return (await listMeetingMatchesForViewer(db, viewer, scope, searchTerm, limit, filters)).items;
}

export async function listMeetingMatchesForViewer(
  db: Db,
  viewer: MeetingViewer,
  scope: MeetingListScope,
  searchTerm: string = "",
  limit: number = 200,
  filters: MeetingListFilters = {},
): Promise<MeetingListResult> {
  const values: unknown[] = [viewer.id];
  const conditions: string[] = [];
  if (scope.kind === "trash") {
    conditions.push("m.deleted_at IS NOT NULL AND m.merged_into IS NULL AND m.owner_id = $1");
  } else if (scope.kind === "personal-folder") {
    conditions.push(readableMeetingSql("$1", isAdmin(viewer.email)));
    values.push(scope.folderId);
    conditions.push(`EXISTS (
      SELECT 1 FROM personal_folder_meetings pfm
      JOIN personal_folders pf ON pf.id = pfm.folder_id
      WHERE pfm.meeting_id = m.id AND pfm.folder_id = $${values.length} AND pf.owner_id = $1
    )`);
  } else {
    conditions.push(listableMeetingSql("$1", isAdmin(viewer.email)));
    if (scope.kind === "mine") conditions.push(`(m.owner_id = $1 OR ${recordedCallSql("m", "$1")})`);
    if (scope.kind === "shared") conditions.push(`m.owner_id <> $1 AND NOT ${recordedCallSql("m", "$1")}`);
    if (scope.kind === "folder") {
      values.push(scope.folderId);
      conditions.push(`m.visibility = 'folder' AND m.folder_id = $${values.length}`);
    }
  }
  const term = searchTerm.trim().slice(0, 200);
  const pattern = `%${escapeLike(term)}%`;
  if (term) {
    values.push(pattern);
    const placeholder = `$${values.length}`;
    conditions.push(`(
      m.content_key IS NOT NULL
      OR m.title ILIKE ${placeholder}
      OR (m.owner_id = $1 AND n.my_notes ILIKE ${placeholder})
      OR (n.generated ->> 'summary') ILIKE ${placeholder}
      OR EXISTS (
        SELECT 1
        FROM jsonb_array_elements(COALESCE(n.generated -> 'sections', '[]'::jsonb)) section,
             jsonb_array_elements(COALESCE(section -> 'items', '[]'::jsonb)) item
        WHERE item ->> 'text' ILIKE ${placeholder}
      )
      OR (${readableTranscriptSql("$1")} AND EXISTS (
        SELECT 1 FROM transcript_lines tl WHERE tl.meeting_id = m.id AND tl.text ILIKE ${placeholder}
      ))
    )`);
  }
  if (filters.folderId) {
    values.push(filters.folderId);
    conditions.push(`m.visibility = 'folder' AND m.folder_id = $${values.length}`);
  }
  if (filters.templateIds || filters.templateName) {
    values.push(filters.templateIds ?? []);
    const idsPlaceholder = `$${values.length}`;
    values.push((filters.templateName ?? "").trim().toLowerCase());
    const namePlaceholder = `$${values.length}`;
    conditions.push(`(
      COALESCE(n.template_id, m.template_id) = ANY(${idsPlaceholder}::uuid[])
      OR (${namePlaceholder} <> '' AND lower(n.generated ->> 'templateName') = ${namePlaceholder})
    )`);
  }
  if (filters.since) {
    values.push(filters.since);
    conditions.push(`m.started_at >= $${values.length}`);
  }
  if (filters.until) {
    values.push(filters.until);
    conditions.push(`m.started_at < $${values.length}`);
  }
  const page = async (before: MeetingListCursor | undefined, pageLimit: number): Promise<ListRow[]> => {
    const pageValues = [...values];
    const pageConditions = [...conditions];
    if (before) {
      pageValues.push(before.startedAtMicros);
      const microsPlaceholder = `$${pageValues.length}`;
      pageValues.push(before.id);
      pageConditions.push(
        `(m.started_at, m.id) < ('epoch'::timestamptz + ${microsPlaceholder}::bigint * interval '1 microsecond', $${pageValues.length})`,
      );
    }
    pageValues.push(pageLimit);
    const result = await db.query<ListRow>(
      `SELECT m.id, m.title, m.state, m.summary_error, m.ended_reason, m.summary_step, m.capture_of, m.source, m.audio_sources, m.visibility, m.folder_id, m.share_transcript,
              f.name AS folder_name, m.owner_id, u.name AS owner_name, u.email AS owner_email, u.avatar_url AS owner_avatar_url,
              m.started_at, m.seconds, n.generated, m.content_key, ${term ? "n.my_notes" : "NULL::text AS my_notes"},
              (EXTRACT(EPOCH FROM m.started_at) * 1000000)::bigint AS started_at_micros,
              COALESCE(n.template_id, m.template_id) AS template_id,
              COALESCE(n.generated ->> 'templateName', t.name) AS template_name,
              (EXISTS (SELECT 1 FROM meeting_e2e me WHERE me.meeting_id = m.id)
                OR EXISTS (SELECT 1 FROM web_sealed_parts wp WHERE wp.meeting_id = m.id)) AS sealed,
              ${inCallSql("m", "$1")} AS in_call,
              ${recordedCallSql("m", "$1")} AS recorded,
              (SELECT array_agg(s.speaker ORDER BY s.first_at)
                 FROM (SELECT tl.speaker, min(tl.at) AS first_at FROM transcript_lines tl
                       WHERE tl.meeting_id = m.id AND tl.speaker <> '' GROUP BY tl.speaker) s) AS speakers
       FROM meetings m
       JOIN users u ON u.id = m.owner_id
       LEFT JOIN folders f ON f.id = m.folder_id
       LEFT JOIN notes n ON n.meeting_id = m.id
       LEFT JOIN templates t ON t.id = COALESCE(n.template_id, m.template_id)
       WHERE ${pageConditions.join(" AND ")}
       ORDER BY m.started_at DESC, m.id DESC
       LIMIT $${pageValues.length}`,
      pageValues,
    );
    return result.rows;
  };
  const wanted = Math.min(Math.max(limit, 1), 500);
  const rows: ListRow[] = [];
  const ciphers = new Map<string, ContentCipher>();
  const matches = new Map<string, MeetingTextMatch>();
  if (!term) {
    rows.push(...(await page(filters.before, wanted)));
    for (const [id, cipher] of await ciphersOfMeetings(rows)) ciphers.set(id, cipher);
  } else {
    const needle = searchNeedle(term);
    let before = filters.before;
    for (;;) {
      const candidates = await page(before, SEARCH_LIST_PAGE);
      const candidateCiphers = await ciphersOfMeetings(candidates);
      const found = await matchListRows(db, candidates, candidateCiphers, viewer.id, pattern, needle);
      for (const row of candidates) {
        const match = found.get(row.id);
        if (!match && row.content_key) continue;
        rows.push(row);
        ciphers.set(row.id, readerOf(candidateCiphers, row.id));
        if (match) matches.set(row.id, match);
        if (rows.length >= wanted) break;
      }
      if (rows.length >= wanted || candidates.length < SEARCH_LIST_PAGE) break;
      const last = candidates[candidates.length - 1]!;
      before = { startedAtMicros: last.started_at_micros, id: last.id };
    }
  }
  const opened = rows.map((row) => {
    const cipher = readerOf(ciphers, row.id);
    return { row, title: cipher.open(row.title), speakers: (row.speakers ?? []).map((speaker) => cipher.open(speaker)), generated: openGeneratedNotes(cipher, row.generated) };
  });
  const participants = await participantsOf(
    db,
    opened.map(({ row, speakers }) => ({
      id: row.id,
      speakers: row.owner_id === viewer.id || row.share_transcript ? speakers : [],
      ownerId: row.owner_id,
      ownerName: row.owner_name,
      ownerEmail: row.owner_email,
      ownerAvatarUrl: row.owner_avatar_url,
    })),
    viewer,
  );
  const items = opened.map(({ row, title, speakers, generated }) => ({
    id: row.id,
    title,
    state: row.state,
    summaryError: row.summary_error,
    endedReason: row.ended_reason,
    summaryStep: row.summary_step,
    captureOf: row.capture_of,
    source: row.source,
    audioSources: row.audio_sources ?? [],
    visibility: row.visibility,
    folderId: row.folder_id,
    folderName: row.folder_name,
    ownerId: row.owner_id,
    ownerName: row.owner_name,
    startedAt: row.started_at.toISOString(),
    startedAtMicros: row.started_at_micros,
    seconds: row.seconds,
    speakers,
    participants: participants.get(row.id) ?? [],
    sectionCounts: (generated?.sections ?? [])
      .map((section) => ({ title: section.title, count: section.items.length }))
      .filter((section) => section.count > 0),
    hasSummary: Boolean(generated),
    summary: generated?.summary ?? "",
    templateId: row.template_id,
    templateName: row.template_name,
    thermometer: thermometerLevelOf(generated?.thermometer),
    sealed: row.sealed,
    inCall: row.in_call,
    recorded: row.recorded,
  }));
  const tasks = new Map(opened.map(({ row, generated }) => [row.id, generated?.tasks ?? []]));
  return { items, matches, tasks };
}

export type SidebarFolder = {
  id: string;
  name: string;
  color: string;
  meetingCount: number;
  memberCount: number;
  isPublic: boolean;
  isMember: boolean;
};

export type SidebarData = { mineCount: number; sharedCount: number; folders: SidebarFolder[]; featuredFolderIds: string[] };

export async function loadSidebar(db: Db, viewer: MeetingViewer): Promise<SidebarData> {
  const counts = await db.query<{ mine: number; shared: number }>(
    `SELECT
       count(*) FILTER (WHERE m.owner_id = $1)::int AS mine,
       count(*) FILTER (WHERE m.owner_id <> $1)::int AS shared
     FROM meetings m WHERE ${listableMeetingSql("$1", isAdmin(viewer.email))}`,
    [viewer.id],
  );
  const folders = await db.query<{
    id: string;
    name: string;
    color: string;
    meeting_count: number;
    member_count: number;
    is_public: boolean;
    is_member: boolean;
  }>(
    `SELECT f.id, f.name, f.color, f.is_public, (fm.user_id IS NOT NULL) AS is_member,
       (SELECT count(*)::int FROM meetings m
         WHERE m.folder_id = f.id AND m.visibility = 'folder' AND m.deleted_at IS NULL) AS meeting_count,
       (SELECT count(*)::int FROM folder_members others
         WHERE others.folder_id = f.id AND others.removed_at IS NULL) AS member_count
     FROM folders f
     LEFT JOIN folder_members fm ON fm.folder_id = f.id AND fm.user_id = $1 AND fm.removed_at IS NULL
     WHERE f.deleted_at IS NULL AND (fm.user_id IS NOT NULL OR f.is_public OR $2)
     ORDER BY f.created_at`,
    [viewer.id, isAdmin(viewer.email)],
  );
  const sidebarFolders = folders.rows.map((row) => ({
    id: row.id,
    name: row.name,
    color: row.color,
    meetingCount: row.meeting_count,
    memberCount: row.member_count,
    isPublic: row.is_public,
    isMember: row.is_member,
  }));
  return {
    mineCount: counts.rows[0]?.mine ?? 0,
    sharedCount: counts.rows[0]?.shared ?? 0,
    folders: sidebarFolders,
    featuredFolderIds: featuredFolderIds(sidebarFolders, await loadRecentFolderIds(db, viewer.id), isAdmin(viewer.email)),
  };
}

const SELF_SPEAKER_LABELS = new Set(["você", "voce", "you", "tú", "tu"]);

export async function countOutsideSpeakers(db: Db, meetingId: string): Promise<number> {
  const result = await db.query<{ speaker: string }>(
    `SELECT DISTINCT tl.speaker FROM transcript_lines tl
     JOIN meetings m ON m.id = tl.meeting_id
     WHERE tl.meeting_id = $1 AND tl.speaker <> ''
       AND (tl.source = 'caption' OR (tl.source = 'tab' AND m.source = 'app'))`,
    [meetingId],
  );
  if (result.rows.length === 0) return 0;
  const cipher = await meetingCipher(db, meetingId);
  const spoken = new Set(result.rows.map((row) => cipher.open(row.speaker).toLowerCase()).filter((speaker) => !SELF_SPEAKER_LABELS.has(speaker)));
  if (spoken.size === 0) return 0;
  const users = await db.query<{ name: string }>("SELECT name FROM users");
  const known = new Set(users.rows.map((row) => row.name.toLowerCase()));
  return [...spoken].filter((speaker) => !known.has(speaker)).length;
}

export async function listSpeakers(db: Db, meetingId: string): Promise<string[]> {
  const result = await db.query<{ speaker: string }>(
    `SELECT speaker FROM (
       SELECT speaker, min(at) AS first_at FROM transcript_lines
       WHERE meeting_id = $1 AND speaker <> '' GROUP BY speaker
     ) s ORDER BY first_at`,
    [meetingId],
  );
  if (result.rows.length === 0) return [];
  const cipher = await meetingCipher(db, meetingId);
  return result.rows.map((row) => cipher.open(row.speaker));
}

export type SpeakerLineInput = { speaker: string; text: string; at: number };

export async function listTranscriptLinesByKey(db: Db, meetingId: string, key: string): Promise<TranscriptLine[]> {
  const result = await db.query<TranscriptRow>(
    "SELECT key, at, source, speaker, text, updated_at FROM transcript_lines WHERE meeting_id = $1 AND key = $2",
    [meetingId, key],
  );
  const cipher = await meetingCipher(db, meetingId);
  return result.rows.map((row) => toTranscriptLine(row, cipher));
}

export const SEPARATED_TAB_KEY_PREFIX = "tab-pessoas-";
export const WHOLE_MIC_KEY_PREFIX = "mic-inteiro-";

const WHOLE_PASS_KEY_PREFIX: Record<AudioSource, string> = { tab: SEPARATED_TAB_KEY_PREFIX, mic: WHOLE_MIC_KEY_PREFIX };

export async function hasTranscriptLines(db: Db, meetingId: string): Promise<boolean> {
  const result = await db.query("SELECT 1 FROM transcript_lines WHERE meeting_id = $1 LIMIT 1", [meetingId]);
  return result.rows.length > 0;
}

export type SegmentWindow = { from: number | null; until: number | null };

export const WHOLE_MEETING: SegmentWindow = { from: null, until: null };

const SEGMENT_CLOCK_SLACK_MS = 5_000;

const LINE_IN_WINDOW_SQL = `($3::double precision IS NULL OR at >= to_timestamp($3::double precision / 1000))
  AND ($4::double precision IS NULL OR at < to_timestamp($4::double precision / 1000))`;

function belongsToCurrentSegment(segmentStart: number, at: number): boolean {
  return at >= segmentStart - SEGMENT_CLOCK_SLACK_MS;
}

export function wholePassWindow(meeting: { segmentStartedAt: Date | null }, passStartedAt: number): SegmentWindow {
  const segmentStart = meeting.segmentStartedAt?.getTime() ?? null;
  if (segmentStart === null) return WHOLE_MEETING;
  if (belongsToCurrentSegment(segmentStart, passStartedAt)) return { from: Math.min(passStartedAt, segmentStart), until: null };
  return { from: passStartedAt, until: segmentStart };
}

export function chunkSegmentWindow(meeting: { segmentStartedAt: Date | null }, chunkAt: number): SegmentWindow {
  const segmentStart = meeting.segmentStartedAt?.getTime() ?? null;
  if (segmentStart === null) return WHOLE_MEETING;
  return belongsToCurrentSegment(segmentStart, chunkAt) ? { from: segmentStart, until: null } : { from: null, until: segmentStart };
}

export async function hasWholePassLines(db: Db, meetingId: string, source: AudioSource, segment: SegmentWindow = WHOLE_MEETING): Promise<boolean> {
  const result = await db.query(`SELECT 1 FROM transcript_lines WHERE meeting_id = $1 AND starts_with(key, $2) AND ${LINE_IN_WINDOW_SQL} LIMIT 1`, [
    meetingId,
    WHOLE_PASS_KEY_PREFIX[source],
    segment.from,
    segment.until,
  ]);
  return result.rows.length > 0;
}

export async function lastLineAt(db: Db, meetingId: string, source: AudioSource, segment: SegmentWindow = WHOLE_MEETING): Promise<number | null> {
  const result = await db.query<{ last_at: Date | null }>(`SELECT max(at) AS last_at FROM transcript_lines WHERE meeting_id = $1 AND source = $2 AND ${LINE_IN_WINDOW_SQL}`, [
    meetingId,
    source,
    segment.from,
    segment.until,
  ]);
  return result.rows[0]?.last_at?.getTime() ?? null;
}

const ANONYMOUS_LABEL_NUMBER = /^Pessoa ([0-9]{1,6})$/;

export async function anonymousSpeakersBefore(db: Db, meetingId: string, source: AudioSource, segment: SegmentWindow): Promise<number> {
  const result = await db.query<{ label: string }>(
    `SELECT DISTINCT label FROM (
       SELECT speaker AS label FROM transcript_lines WHERE meeting_id = $1 AND NOT (source = $2 AND ${LINE_IN_WINDOW_SQL})
       UNION ALL SELECT speaker FROM meeting_speakers WHERE meeting_id = $1
       UNION ALL SELECT original_label FROM meeting_speakers WHERE meeting_id = $1 AND original_label IS NOT NULL
     ) labels`,
    [meetingId, source, segment.from, segment.until],
  );
  const cipher = await meetingCipher(db, meetingId);
  let highest = 0;
  for (const row of result.rows) {
    const number = ANONYMOUS_LABEL_NUMBER.exec(cipher.open(row.label))?.[1];
    if (number) highest = Math.max(highest, Number(number));
  }
  return highest;
}

export async function segmentStartOf(db: Db, meetingId: string, lock = false): Promise<Date | null> {
  const result = await db.query<{ segment_started_at: Date | null }>(`SELECT segment_started_at FROM meetings WHERE id = $1${lock ? " FOR UPDATE" : ""}`, [meetingId]);
  return result.rows[0]?.segment_started_at ?? null;
}

export async function replaceLinesWithWholePass(
  pool: Pool,
  meetingId: string,
  source: AudioSource,
  pass: { startedAt: number; lines: (speakersBefore: number) => SpeakerLineInput[] },
  options: { settlePendingChunks?: boolean } = {},
): Promise<number> {
  const settledFiles: string[] = [];
  let replaced = 0;
  await withTransaction(pool, async (db) => {
    const segment = wholePassWindow({ segmentStartedAt: await segmentStartOf(db, meetingId, true) }, pass.startedAt);
    const cipher = await meetingCipher(db, meetingId);
    const lines = pass.lines(await anonymousSpeakersBefore(db, meetingId, source, segment));
    if (lines.length === 0) return;
    const keyPrefix = segment.from === null ? WHOLE_PASS_KEY_PREFIX[source] : `${WHOLE_PASS_KEY_PREFIX[source]}${segment.from}-`;
    await db.query(`DELETE FROM transcript_lines WHERE meeting_id = $1 AND source = $2 AND ${LINE_IN_WINDOW_SQL}`, [meetingId, source, segment.from, segment.until]);
    for (const [index, line] of lines.entries()) {
      await db.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text)
         VALUES ($1, $2, to_timestamp($3::double precision / 1000), $4, $5, $6)`,
        [meetingId, `${keyPrefix}${String(index + 1).padStart(5, "0")}`, line.at, source, cipher.label(line.speaker), cipher.seal(line.text)],
      );
    }
    replaced = lines.length;
    if (options.settlePendingChunks) {
      const settled = await db.query<{ file_path: string | null }>(
        `WITH pending AS (
           SELECT id, file_path FROM audio_chunks
           WHERE meeting_id = $1 AND source = $2 AND state = 'pending'
             AND ($3::bigint IS NULL OR at >= $3::bigint) AND ($4::bigint IS NULL OR at < $4::bigint)
           FOR UPDATE
         )
         UPDATE audio_chunks c SET state = 'transcribed', file_path = NULL, error = NULL, updated_at = now()
         FROM pending WHERE c.id = pending.id
         RETURNING pending.file_path`,
        [meetingId, source, segment.from, segment.until],
      );
      for (const row of settled.rows) if (row.file_path) settledFiles.push(row.file_path);
    }
  });
  if (replaced === 0) return 0;
  await Promise.all(settledFiles.map((filePath) => unlink(filePath).catch(() => {})));
  await dropEchoedMicLines(pool, meetingId).catch((error) => console.error(`[aveia] não consegui tirar o eco do microfone em ${meetingId}`, error));
  return replaced;
}
