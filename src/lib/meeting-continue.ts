import { LIMITS } from "./config";
import type { Db } from "./db";
import { HttpError } from "./errors";
import type { MeetingSource, MeetingState } from "./meetings";

export const CONTINUE_TIME_ZONE = "America/Sao_Paulo";

const CONTINUABLE_STATES: readonly MeetingState[] = ["ready", "summary-failed"];

export type ContinueCandidate = {
  ownerId: string;
  state: MeetingState;
  source: MeetingSource;
  startedAt: Date;
  trashed: boolean;
  merged: boolean;
  sealed: boolean;
};

const dayFormatter = new Intl.DateTimeFormat("en-CA", { timeZone: CONTINUE_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit" });

export function recordingDay(at: Date): string {
  return dayFormatter.format(at);
}

export function sameRecordingDay(startedAt: Date, now: Date): boolean {
  return recordingDay(startedAt) === recordingDay(now);
}

export function continueRefusal(candidate: ContinueCandidate | null, ownerId: string, now: Date, sealedOnly: boolean): HttpError | null {
  if (!candidate) return new HttpError(404, "continue-not-found", "Não encontrei essa reunião.");
  if (candidate.ownerId !== ownerId) return new HttpError(403, "continue-not-owner", "Só quem gravou a reunião pode continuar a gravação.");
  if (candidate.merged) return new HttpError(409, "continue-merged", "Esta reunião foi juntada a outra nota e não pode continuar.");
  if (candidate.trashed) return new HttpError(409, "continue-trashed", "Esta reunião está na lixeira. Tire da lixeira antes de continuar.");
  if (candidate.source !== "app") return new HttpError(409, "continue-not-app", "Só dá para continuar uma reunião gravada no app do computador.");
  if (candidate.state === "recording") return new HttpError(409, "continue-recording", "Esta reunião ainda está gravando.");
  if (candidate.sealed && !CONTINUABLE_STATES.includes(candidate.state)) return new HttpError(409, "continue-not-ready", "A nota desta reunião ainda está sendo escrita. Continue quando ela ficar pronta.");
  if (!sameRecordingDay(candidate.startedAt, now)) return new HttpError(409, "continue-other-day", "Só dá para continuar uma reunião do mesmo dia. Comece uma gravação nova.");
  if (sealedOnly && !candidate.sealed) return new HttpError(409, "continue-not-sealed", "Esta reunião foi gravada sem criptografia e não pode continuar. Comece uma gravação nova.");
  return null;
}

export function canContinueMeeting(candidate: ContinueCandidate, viewerId: string, now: Date, sealedOnly: boolean): boolean {
  return continueRefusal(candidate, viewerId, now, sealedOnly) === null;
}

export async function loadContinueCandidate(db: Db, meetingId: string): Promise<ContinueCandidate | null> {
  const found = await db.query<{ owner_id: string; state: MeetingState; source: MeetingSource; started_at: Date; trashed: boolean; merged: boolean; sealed: boolean }>(
    `SELECT m.owner_id, m.state, m.source, m.started_at,
            m.deleted_at IS NOT NULL AS trashed,
            m.merged_into IS NOT NULL AS merged,
            EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) AS sealed
       FROM meetings m WHERE m.id = $1`,
    [meetingId],
  );
  const row = found.rows[0];
  if (!row) return null;
  return { ownerId: row.owner_id, state: row.state, source: row.source, startedAt: row.started_at, trashed: row.trashed, merged: row.merged, sealed: row.sealed };
}

export async function otherRecordingOf(db: Db, ownerId: string, meetingId: string, now: Date): Promise<boolean> {
  const found = await db.query(
    `SELECT 1 FROM meetings
      WHERE owner_id = $1 AND id <> $2 AND state = 'recording' AND deleted_at IS NULL
        AND GREATEST(COALESCE(last_beat_at, started_at), COALESCE(segment_started_at, started_at)) > $3::timestamptz - make_interval(secs => $4)
      LIMIT 1`,
    [ownerId, meetingId, now, LIMITS.appAudioTimeoutSeconds],
  );
  return (found.rowCount ?? 0) > 0;
}

export async function requireContinuable(db: Db, ownerId: string, meetingId: string, now: Date, sealedOnly: boolean): Promise<void> {
  const refusal = continueRefusal(await loadContinueCandidate(db, meetingId), ownerId, now, sealedOnly);
  if (refusal) throw refusal;
}

export async function refuseWhileRecordingAnother(db: Db, ownerId: string, meetingId: string, now: Date): Promise<void> {
  if (await otherRecordingOf(db, ownerId, meetingId, now)) {
    throw new HttpError(409, "recording-busy", "Você já está gravando outra reunião. Pare essa gravação antes de continuar esta.");
  }
}
