import type { Pool } from "pg";
import { LIMITS } from "./config";
import { endMeeting } from "./meetings";
import { capturesLeftWaiting, deliverCapture, staleCaptureWaits, WAITING_CAPTURE } from "./capture";
import { countPendingChunks } from "./chunks";
import { retryColmeiaDeliveries, sendQueuedColmeiaDeliveries } from "./colmeia";
import { startConfiguredResend } from "./colmeia-resend";
import { purgeColmeiaAudioNow, sendRequestedColmeiaAudio } from "./colmeia-audio";
import { dataDirectory } from "./paths";
import { finishAppRecordingInBackground, summarizeInBackground } from "./route-helpers";
import { generateNotesForMeeting, type NotesModel } from "./notes/generate";
import { isSummaryRunningHere, RESUMED_SUMMARY_MARK } from "./summary-runs";
import { deleteStalePendingBrowsers } from "./browser-devices";
import { deleteExpiredLinks } from "./device-links";
import { deleteUnclaimedWebParts } from "./web-sealed-parts";
import { releaseAbandonedSealedCaptures } from "./sealed-capture";

export type StaleSweepResult = { closedByBeat: string[]; closedAbandoned: string[]; unstuck: string[]; appAudioGaveUp: string[] };

export async function closeStaleMeetings(pool: Pool, now: Date = new Date()): Promise<StaleSweepResult> {
  const idleBefore = new Date(now.getTime() - LIMITS.abandonedRecordingSeconds * 1000);
  const abandoned = await pool.query<{ id: string }>(
    `SELECT id FROM meetings
     WHERE state = 'recording' AND source <> 'captions'
       AND GREATEST(COALESCE(last_beat_at, started_at), COALESCE(segment_started_at, started_at)) < $1::timestamptz`,
    [idleBefore],
  );
  const closedAbandoned: string[] = [];
  for (const row of abandoned.rows) {
    if (await endMeeting(pool, row.id, "beat-timeout", now, { idleBefore })) closedAbandoned.push(row.id);
  }
  const silent = await pool.query<{ id: string }>(
    `SELECT id FROM meetings
     WHERE state = 'recording' AND source = 'captions'
       AND COALESCE(last_beat_at, started_at) < $1::timestamptz - make_interval(secs => $2)`,
    [now, LIMITS.captionBeatTimeoutSeconds],
  );
  const closedByBeat: string[] = [];
  for (const row of silent.rows) {
    if (await endMeeting(pool, row.id, "beat-timeout", now)) closedByBeat.push(row.id);
  }
  const stuck = await pool.query<{ id: string }>(
    `UPDATE meetings SET state = 'summary-failed', summary_error = 'model-error', summary_step = NULL, updated_at = now()
     WHERE state = 'summarizing' AND ended_reason IS DISTINCT FROM 'receiving-app-audio' AND ended_reason IS DISTINCT FROM $3
       AND updated_at < $1::timestamptz - make_interval(secs => $2)
     RETURNING id`,
    [now, LIMITS.summarizingTimeoutSeconds, WAITING_CAPTURE],
  );
  const gaveUp = await pool.query<{ id: string }>(
    `UPDATE meetings SET ended_reason = 'stopped', updated_at = now()
     WHERE state = 'summarizing' AND ended_reason = 'receiving-app-audio'
       AND updated_at < $1::timestamptz - make_interval(secs => $2)
     RETURNING id`,
    [now, LIMITS.appAudioTimeoutSeconds],
  );
  return { closedByBeat, closedAbandoned, unstuck: stuck.rows.map((row) => row.id), appAudioGaveUp: gaveUp.rows.map((row) => row.id) };
}

export type InterruptedSummary = { id: string; ownerName: string };

export async function claimInterruptedSummaries(pool: Pool, now: Date = new Date()): Promise<InterruptedSummary[]> {
  const candidates = await pool.query<{ id: string }>(
    `SELECT id FROM meetings
     WHERE state = 'summarizing' AND ended_reason IS DISTINCT FROM 'receiving-app-audio' AND ended_reason IS DISTINCT FROM $4
       AND summary_error IS DISTINCT FROM $3
       AND updated_at < $1::timestamptz - make_interval(secs => $2)`,
    [now, LIMITS.summaryResumeSeconds, RESUMED_SUMMARY_MARK, WAITING_CAPTURE],
  );
  const claimed: InterruptedSummary[] = [];
  for (const candidate of candidates.rows) {
    if (isSummaryRunningHere(candidate.id)) continue;
    const marked = await pool.query<{ id: string; owner_name: string }>(
      `UPDATE meetings m SET summary_error = $4, updated_at = now()
       FROM users u
       WHERE m.id = $1 AND u.id = m.owner_id AND m.state = 'summarizing'
         AND m.summary_error IS DISTINCT FROM $4
         AND m.updated_at < $2::timestamptz - make_interval(secs => $3)
       RETURNING m.id, u.name AS owner_name`,
      [candidate.id, now, LIMITS.summaryResumeSeconds, RESUMED_SUMMARY_MARK],
    );
    const row = marked.rows[0];
    if (row) claimed.push({ id: row.id, ownerName: row.owner_name });
  }
  return claimed;
}

export async function sweepAndSummarize(
  pool: Pool,
  now: Date = new Date(),
  model?: NotesModel | null,
): Promise<StaleSweepResult> {
  for (const interrupted of await claimInterruptedSummaries(pool, now)) {
    console.log(`[aveia] resuming the summary of ${interrupted.id}, cut by a server restart`);
    summarizeInBackground(pool, interrupted.id, interrupted.ownerName);
  }
  const result = await closeStaleMeetings(pool, now);
  const closed = [...result.closedAbandoned, ...result.closedByBeat];
  const waitingForTranscription = new Set<string>();
  for (const id of closed) {
    if ((await countPendingChunks(pool, id)) > 0) waitingForTranscription.add(id);
    else await generateNotesForMeeting(pool, id, model === undefined ? {} : { model });
  }
  for (const row of await ownersOf(pool, [...waitingForTranscription])) summarizeInBackground(pool, row.id, row.owner_name);
  for (const row of await ownersOf(pool, result.appAudioGaveUp)) await finishAppRecordingInBackground(pool, row.id, row.owner_name);
  await settleCaptureWaits(pool, now);
  await releaseAbandonedSealedCaptures(pool, now);
  await deleteUnclaimedWebParts(pool, now);
  await deleteExpiredLinks(pool);
  await deleteStalePendingBrowsers(pool);
  void retryColmeiaDeliveries(pool).catch((error) => console.error(`[aveia] colmeia retry failed with ${error instanceof Error ? error.name : "error"}`));
  void startConfiguredResend(pool)
    .then(() => sendQueuedColmeiaDeliveries(pool))
    .catch((error) => console.error(`[aveia] colmeia resend failed with ${error instanceof Error ? error.name : "error"}`));
  void sendRequestedColmeiaAudio(pool).catch((error) => console.error(`[aveia] colmeia audio send failed with ${error instanceof Error ? error.name : "error"}`));
  void purgeColmeiaAudioNow(pool, dataDirectory()).catch((error) => console.error(`[aveia] colmeia audio purge failed with ${error instanceof Error ? error.name : "error"}`));
  return result;
}

async function ownersOf(pool: Pool, meetingIds: string[]): Promise<{ id: string; owner_name: string }[]> {
  if (meetingIds.length === 0) return [];
  const owners = await pool.query<{ id: string; owner_name: string }>(
    "SELECT m.id, u.name AS owner_name FROM meetings m JOIN users u ON u.id = m.owner_id WHERE m.id = ANY($1::text[])",
    [meetingIds],
  );
  return owners.rows;
}

async function settleCaptureWaits(pool: Pool, now: Date): Promise<void> {
  for (const row of await ownersOf(pool, await staleCaptureWaits(pool, now))) await finishAppRecordingInBackground(pool, row.id, row.owner_name);
  for (const chosenId of await capturesLeftWaiting(pool)) {
    await deliverCapture(pool, chosenId, (siblingId, siblingOwner) => summarizeInBackground(pool, siblingId, siblingOwner));
  }
}

type GlobalWithSweeper = typeof globalThis & { aveiaSweeper?: NodeJS.Timeout };

export function startBackgroundSweeper(pool: Pool, intervalMs: number = 10_000): void {
  const holder = globalThis as GlobalWithSweeper;
  if (holder.aveiaSweeper) return;
  let running = false;
  holder.aveiaSweeper = setInterval(() => {
    if (running) return;
    running = true;
    sweepAndSummarize(pool)
      .catch((error) => console.error("[aveia] varredura de reuniões paradas falhou", error))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  holder.aveiaSweeper.unref();
}
