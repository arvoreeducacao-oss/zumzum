import type { Pool } from "pg";
import type { CaptionBatch } from "./captions";
import { loadCapturePreferences } from "./capture-preferences";
import { refuseWhileRecordingAnother, requireContinuable } from "./meeting-continue";
import { cipherOfMeeting } from "./content";
import { withTransaction } from "./db";
import { sealMeetingIn, type MeetingSealUpdate } from "./e2e-meetings";
import { HttpError } from "./errors";
import {
  createMeeting,
  endMeeting,
  isActiveFolderMember,
  upsertCaptionLines,
  type MeetingSource,
} from "./meetings";
import { rememberInviteesLater } from "./meeting-invitees";
import { attachPreparation } from "./preparations";
import { recurringTeamFor } from "./recurring";
import { isSealedMeeting, sealedOnlyRefusal } from "./sealed-guard";
import type { User } from "./users";

export const DEFAULT_MEET_TITLE = "Reunião no Meet";
export const DEFAULT_APP_TITLE = "Reunião no computador";
export const CONTINUE_WINDOW_SECONDS = 600;

export type CaptionResponse = {
  recording: boolean;
  meetingId: string | null;
  startedAt: number | null;
  meetingStartedAt?: number;
  now: number;
  url: string | null;
  audioFollows?: boolean;
  sealed?: boolean;
};

type LiveRow = { id: string; started_at: Date; title: string; seconds: number; segment_started_at: Date | null };

const LIVE_COLUMNS = "id, started_at, title, seconds, segment_started_at";

export type ContinueTarget = { meetingId: string } | { title: string };

function recordingStartedAt(live: LiveRow): number {
  return (live.segment_started_at ?? live.started_at).getTime() - live.seconds * 1000;
}

async function findLiveMeeting(pool: Pool, userId: string, tabKey: string): Promise<LiveRow | null> {
  const result = await pool.query<LiveRow>(
    `SELECT ${LIVE_COLUMNS} FROM meetings
     WHERE owner_id = $1 AND ext_room_id = $2 AND state = 'recording' AND deleted_at IS NULL
     ORDER BY started_at DESC LIMIT 1`,
    [userId, tabKey],
  );
  return result.rows[0] ?? null;
}

async function meetingToContinue(pool: Pool, ownerId: string, target: ContinueTarget, now: Date): Promise<string | null> {
  if ("meetingId" in target) return target.meetingId;
  if (!target.title || target.title === DEFAULT_APP_TITLE) return null;
  const recent = await pool.query<{ id: string; title: string; content_key: string | null }>(
    `SELECT id, title, content_key FROM meetings
     WHERE owner_id = $1 AND source = 'app' AND deleted_at IS NULL AND state <> 'recording'
       AND ended_at >= $2::timestamptz - make_interval(secs => $3)
     ORDER BY ended_at DESC`,
    [ownerId, now, CONTINUE_WINDOW_SECONDS],
  );
  for (const row of recent.rows) {
    if ((await cipherOfMeeting(row.id, row.content_key)).open(row.title) === target.title) return row.id;
  }
  return null;
}

async function adoptBatchTitle(pool: Pool, meetingId: string, title: string, defaultTitle: string): Promise<void> {
  if (!title || (await isSealedMeeting(pool, meetingId))) return;
  const current = await pool.query<{ title: string; content_key: string | null }>("SELECT title, content_key FROM meetings WHERE id = $1", [meetingId]);
  const row = current.rows[0];
  if (!row) return;
  const cipher = await cipherOfMeeting(meetingId, row.content_key);
  const shown = cipher.open(row.title);
  if ((shown !== "" && shown !== defaultTitle) || shown === title) return;
  await pool.query("UPDATE meetings SET title = $2 WHERE id = $1 AND title = $3", [meetingId, cipher.seal(title), row.title]);
}

export async function continueAppMeeting(
  pool: Pool,
  ownerId: string,
  target: ContinueTarget,
  tabKey: string,
  segmentStart: Date,
  now: Date,
  sealedOnly = false,
): Promise<LiveRow | null> {
  const meetingId = await meetingToContinue(pool, ownerId, target, now);
  if (!meetingId) return null;
  const chosen = "meetingId" in target;
  if (chosen) await requireContinuable(pool, ownerId, meetingId, now, sealedOnly);
  try {
    const continued = await pool.query<LiveRow>(
      `UPDATE meetings SET
         state = 'recording', ext_room_id = $3, segment_started_at = $4, last_beat_at = $5,
         ended_at = NULL, ended_reason = NULL, summary_error = NULL, captions_off_at = NULL,
         on_end_folder_id = NULL, resumed_at = CASE WHEN $6::boolean THEN array_append(resumed_at, $4::timestamptz) ELSE resumed_at END, updated_at = now()
       WHERE id = $1 AND owner_id = $2 AND source = 'app' AND deleted_at IS NULL AND merged_into IS NULL AND state <> 'recording'
         AND (NOT $6::boolean OR state IN ('ready', 'summary-failed') OR NOT EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = meetings.id))
       RETURNING ${LIVE_COLUMNS}`,
      [meetingId, ownerId, tabKey, segmentStart, now, chosen],
    );
    const live = continued.rows[0] ?? null;
    if (!live && chosen) await requireContinuable(pool, ownerId, meetingId, now, sealedOnly);
    return live;
  } catch (error) {
    if ((error as { code?: string }).code === "23505") {
      if (chosen) throw new HttpError(409, "continue-recording", "Esta reunião ainda está gravando.");
      return null;
    }
    throw error;
  }
}

async function startLiveMeeting(
  pool: Pool,
  user: User,
  batch: CaptionBatch,
  now: Date,
  source: MeetingSource,
  continuation: { meetingId?: string; segmentStart: Date; startedAt: Date },
  calendarEventId?: string,
): Promise<LiveRow> {
  const title = batch.title || (source === "app" ? DEFAULT_APP_TITLE : DEFAULT_MEET_TITLE);
  if (source === "app") {
    const target: ContinueTarget = continuation.meetingId ? { meetingId: continuation.meetingId } : { title };
    const continued = await continueAppMeeting(pool, user.id, target, batch.tabKey, continuation.segmentStart, now);
    if (continued) return continued;
  }
  const recurringTeam = (await loadCapturePreferences(pool, user.id)).recurringSameTeam && batch.title ? await recurringTeamFor(pool, user.id, batch.title) : null;
  const onEndFolderId =
    recurringTeam ??
    (user.defaultFolderId && (await isActiveFolderMember(pool, user.defaultFolderId, user.id)) ? user.defaultFolderId : null);
  let createdId: string | null = null;
  try {
    createdId = await createMeeting(pool, {
      ownerId: user.id,
      title,
      source,
      extRoomId: batch.tabKey,
      onEndFolderId,
      now: continuation.startedAt,
    });
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code !== "23505") throw error;
  }
  const live = await findLiveMeeting(pool, user.id, batch.tabKey);
  if (!live) throw new Error("Não consegui abrir a gravação.");
  if (calendarEventId && createdId === live.id) {
    await attachPreparation(pool, user.id, calendarEventId, live.id);
    rememberInviteesLater(pool, user, calendarEventId, live.id);
  }
  return live;
}

async function continueSealedMeeting(pool: Pool, ownerId: string, meetingId: string | undefined, tabKey: string, segmentStart: Date, now: Date): Promise<LiveRow> {
  const continued = meetingId ? await continueAppMeeting(pool, ownerId, { meetingId }, tabKey, segmentStart, now, true) : null;
  if (!continued) throw sealedOnlyRefusal();
  return continued;
}

async function startSealedMeeting(
  pool: Pool,
  user: User,
  batch: CaptionBatch,
  startedAt: Date,
  source: MeetingSource,
  sealed: MeetingSealUpdate,
  calendarEventId?: string,
): Promise<LiveRow> {
  const onEndFolderId = user.defaultFolderId && (await isActiveFolderMember(pool, user.defaultFolderId, user.id)) ? user.defaultFolderId : null;
  let createdId: string | null = null;
  try {
    createdId = await withTransaction(pool, async (db) => {
      const id = await createMeeting(db, { ownerId: user.id, title: "", source, extRoomId: batch.tabKey, onEndFolderId, now: startedAt });
      await sealMeetingIn(db, id, user, sealed);
      return id;
    });
  } catch (error) {
    if ((error as { code?: string }).code !== "23505") throw error;
  }
  const live = await findLiveMeeting(pool, user.id, batch.tabKey);
  if (!live) throw new Error("Não consegui abrir a gravação.");
  if (calendarEventId && createdId === live.id) {
    await attachPreparation(pool, user.id, calendarEventId, live.id);
    rememberInviteesLater(pool, user, calendarEventId, live.id);
  }
  return live;
}

export async function handleCaptionBatch(
  pool: Pool,
  user: User,
  batch: CaptionBatch,
  options: {
    now: Date;
    baseUrl: string;
    onStopped: (meetingId: string) => void;
    source?: MeetingSource;
    dropKeyPrefix?: string;
    continueMeetingId?: string;
    calendarEventId?: string;
    segmentStart?: Date;
    sealedStart?: MeetingSealUpdate;
    sealedOnly?: boolean;
    recordedAt?: Date;
  },
): Promise<CaptionResponse> {
  const nowMillis = options.now.getTime();
  const source = options.source ?? "captions";
  const segmentStart = options.recordedAt ?? options.segmentStart ?? options.now;
  let live = await findLiveMeeting(pool, user.id, batch.tabKey);
  if (!live && batch.command === "start" && options.continueMeetingId && !options.sealedStart) {
    await refuseWhileRecordingAnother(pool, user.id, options.continueMeetingId, options.now);
  }
  if (!live && batch.command === "start" && options.sealedStart) {
    live = await startSealedMeeting(pool, user, batch, options.recordedAt ?? options.now, source, options.sealedStart, options.calendarEventId);
  } else if (!live && batch.command === "start" && options.sealedOnly) {
    live = await continueSealedMeeting(pool, user.id, options.continueMeetingId, batch.tabKey, segmentStart, options.now);
  } else if (!live && batch.command === "start") {
    live = await startLiveMeeting(
      pool,
      user,
      batch,
      options.now,
      source,
      {
        meetingId: options.continueMeetingId,
        segmentStart,
        startedAt: options.recordedAt ?? options.now,
      },
      options.calendarEventId,
    );
  }
  if (!live) {
    return { recording: false, meetingId: null, startedAt: null, now: nowMillis, url: null };
  }
  const sealedLive = await isSealedMeeting(pool, live.id);
  if (options.sealedStart && !sealedLive) throw new HttpError(409, "recording-open", "Já existe uma gravação sem criptografia nesta sessão. Pare essa gravação antes.");
  if (sealedLive && batch.lines.length > 0) throw new HttpError(409, "sealed", "Esta reunião é cifrada no app. O texto vai cifrado, não pela legenda.");
  if (options.sealedOnly && !sealedLive && batch.lines.length > 0) throw sealedOnlyRefusal();
  if (options.dropKeyPrefix) {
    await pool.query("DELETE FROM transcript_lines WHERE meeting_id = $1 AND starts_with(key, $2)", [live.id, options.dropKeyPrefix]);
  }
  await upsertCaptionLines(pool, live.id, batch.lines);
  await pool.query(
    `UPDATE meetings SET
       last_beat_at = $2,
       captions_off_at = CASE WHEN $3::boolean THEN NULL ELSE COALESCE(captions_off_at, $2) END,
       updated_at = now()
     WHERE id = $1`,
    [live.id, options.now, batch.captions],
  );
  if (!sealedLive) await adoptBatchTitle(pool, live.id, batch.title, source === "app" ? DEFAULT_APP_TITLE : DEFAULT_MEET_TITLE);
  const url = `${options.baseUrl}/n/${live.id}`;
  if (batch.command === "stop") {
    const audioFollows = batch.receivingAudio && source === "app";
    const endedAt = options.recordedAt && options.recordedAt.getTime() >= (live.segment_started_at ?? live.started_at).getTime() ? options.recordedAt : options.now;
    const ended = await endMeeting(pool, live.id, audioFollows ? "receiving-app-audio" : "stopped", endedAt);
    if (ended && !audioFollows) options.onStopped(live.id);
    return { recording: false, meetingId: live.id, startedAt: recordingStartedAt(live), meetingStartedAt: live.started_at.getTime(), now: nowMillis, url, audioFollows: ended && audioFollows, ...(sealedLive ? { sealed: true } : {}) };
  }
  return { recording: true, meetingId: live.id, startedAt: recordingStartedAt(live), meetingStartedAt: live.started_at.getTime(), now: nowMillis, url, ...(sealedLive ? { sealed: true } : {}) };
}
