import type { Pool } from "pg";
import { parseCaptionLines, type CaptionLineInput } from "./captions";
import { readsMeetCaptions } from "./config";
import { userCipher, userCipherForWrite } from "./content";
import { badRequest, notFound } from "./errors";
import { upsertCaptionLines } from "./meetings";
import type { User } from "./users";

export const SPEAKER_TURN_LIMITS = {
  turnsPerBatch: 500,
  keyChars: 120,
  speakerChars: 120,
  roomChars: 40,
  participantChars: 200,
  longestTurnMs: 10 * 60 * 1000,
  oldestTurnMs: 6 * 60 * 60 * 1000,
  futureSlackMs: 60 * 1000,
  keptDays: 30,
  beforeMeetingMs: 60 * 1000,
  captionsPerBatch: 200,
};

export const MEETING_TURN_LIMITS = {
  marginMs: 60 * 1000,
  longestSpanMs: 8 * 60 * 60 * 1000,
  turnsPerAnswer: 5000,
};

export type MeetingTurn = { speaker: string; from: number; to: number };

export type SpeakerTurnInput = { key: string; speaker: string; participant: string; from: number; to: number };
export type SpeakerBatch = { room: string; turns: SpeakerTurnInput[]; captions: CaptionLineInput[] };
export type SpeakerResponse = {
  recording: boolean;
  meetingId: string | null;
  startedAt: number | null;
  now: number;
  kept: number;
  readCaptions: boolean;
  captionsKept: number;
};

const ROOM_PATTERN = /^[a-z0-9-]*$/;
const ICON_SNAKE_CASE = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/;
const ICON_WORDS = new Set(["person", "mic", "videocam", "keep", "close", "chat", "devices", "domain", "visibility", "info", "lock", "group", "people", "badge"]);

export function looksLikeIconText(name: string): boolean {
  const said = name.trim();
  return ICON_SNAKE_CASE.test(said) || ICON_WORDS.has(said);
}

function epochOf(value: unknown): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;
}

export function parseSpeakerBatch(body: Record<string, unknown>, now: number): SpeakerBatch {
  const room = typeof body.room === "string" ? body.room.trim().toLowerCase().slice(0, SPEAKER_TURN_LIMITS.roomChars) : "";
  if (!ROOM_PATTERN.test(room)) throw badRequest("Informe room com o código da reunião.");
  const raw = Array.isArray(body.turns) ? body.turns.slice(0, SPEAKER_TURN_LIMITS.turnsPerBatch) : [];
  const turns: SpeakerTurnInput[] = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const record = item as Record<string, unknown>;
    const key = typeof record.key === "string" ? record.key.trim() : "";
    const speaker = typeof record.speaker === "string" ? record.speaker.replace(/\s+/g, " ").trim() : "";
    const from = epochOf(record.from);
    const to = epochOf(record.to);
    const participant = typeof record.participant === "string" ? record.participant.trim().slice(0, SPEAKER_TURN_LIMITS.participantChars) : "";
    if (!key || key.length > SPEAKER_TURN_LIMITS.keyChars || !speaker || speaker.length > SPEAKER_TURN_LIMITS.speakerChars || looksLikeIconText(speaker)) continue;
    if (from === null || to === null || to < from || to - from > SPEAKER_TURN_LIMITS.longestTurnMs) continue;
    if (from < now - SPEAKER_TURN_LIMITS.oldestTurnMs || to > now + SPEAKER_TURN_LIMITS.futureSlackMs) continue;
    turns.push({ key, speaker, participant, from, to });
  }
  const captions = parseCaptionLines(body.captions, now, SPEAKER_TURN_LIMITS.captionsPerBatch);
  return { room, turns, captions };
}

type LiveRow = { id: string; started_at: Date };

export async function liveRecording(pool: Pool, userId: string): Promise<LiveRow | null> {
  const result = await pool.query<LiveRow>(
    `SELECT id, started_at FROM meetings
     WHERE owner_id = $1 AND state = 'recording' AND deleted_at IS NULL AND source IN ('app', 'audio')
     ORDER BY started_at DESC LIMIT 1`,
    [userId],
  );
  return result.rows[0] ?? null;
}

export async function handleSpeakerBatch(
  pool: Pool,
  user: User,
  batch: SpeakerBatch,
  now: Date,
  readCaptions: boolean = readsMeetCaptions(),
): Promise<SpeakerResponse> {
  const nowMillis = now.getTime();
  const live = await liveRecording(pool, user.id);
  if (!live) return { recording: false, meetingId: null, startedAt: null, now: nowMillis, kept: 0, readCaptions: false, captionsKept: 0 };
  const since = live.started_at.getTime() - SPEAKER_TURN_LIMITS.beforeMeetingMs;
  const own = user.name.trim().toLowerCase();
  const turns = batch.turns.filter((turn) => turn.to >= since && turn.speaker.toLowerCase() !== own);
  if (turns.length > 0) {
    const cipher = await userCipherForWrite(pool, user.id);
    await pool.query(
      `INSERT INTO speaker_turns (owner_id, turn_key, room, speaker, participant_id, started_at, ended_at)
       SELECT $1, t.key, $2, t.speaker, t.participant, to_timestamp(t.from_ms::double precision / 1000), to_timestamp(t.to_ms::double precision / 1000)
       FROM unnest($3::text[], $4::text[], $5::text[], $6::bigint[], $7::bigint[]) AS t(key, speaker, participant, from_ms, to_ms)
       ON CONFLICT (owner_id, turn_key) DO UPDATE SET
         speaker = EXCLUDED.speaker,
         participant_id = EXCLUDED.participant_id,
         room = EXCLUDED.room,
         started_at = LEAST(speaker_turns.started_at, EXCLUDED.started_at),
         ended_at = GREATEST(speaker_turns.ended_at, EXCLUDED.ended_at),
         updated_at = now()`,
      [user.id, batch.room, turns.map((turn) => turn.key), turns.map((turn) => cipher.seal(turn.speaker)), turns.map((turn) => turn.participant), turns.map((turn) => turn.from), turns.map((turn) => turn.to)],
    );
    await pool.query(
      "DELETE FROM speaker_turns WHERE owner_id = $1 AND started_at < $2::timestamptz - make_interval(days => $3)",
      [user.id, now, SPEAKER_TURN_LIMITS.keptDays],
    );
  }
  const captions = readCaptions ? batch.captions.filter((line) => line.seenAt >= since) : [];
  const stored = captions.length > 0 ? await upsertCaptionLines(pool, live.id, captions) : null;
  const captionsKept = stored ? stored.inserted + stored.updated : 0;
  return { recording: true, meetingId: live.id, startedAt: live.started_at.getTime(), now: nowMillis, kept: turns.length, readCaptions, captionsKept };
}

export function parseTurnSpan(query: URLSearchParams): { from: number; to: number } {
  const from = epochOf(Number(query.get("from")));
  const to = epochOf(Number(query.get("to")));
  if (from === null || to === null || to < from) throw badRequest("Informe from e to com o trecho da gravação.", "invalid-span");
  return { from, to: Math.min(to, from + MEETING_TURN_LIMITS.longestSpanMs) };
}

export async function meetingSpeakerTurns(pool: Pool, meetingId: string, user: Pick<User, "id" | "name">, span: { from: number; to: number }): Promise<MeetingTurn[]> {
  const meeting = await pool.query("SELECT 1 FROM meetings WHERE id = $1 AND owner_id = $2 AND deleted_at IS NULL", [meetingId, user.id]);
  if (meeting.rows.length === 0) throw notFound("Não encontrei essa reunião.");
  const turns = await pool.query<{ speaker: string; started_at: Date; ended_at: Date }>(
    `SELECT speaker, started_at, ended_at FROM speaker_turns
     WHERE owner_id = $1
       AND started_at <= to_timestamp($3::double precision / 1000)
       AND ended_at >= to_timestamp($2::double precision / 1000)
     ORDER BY started_at, id
     LIMIT $4`,
    [user.id, span.from - MEETING_TURN_LIMITS.marginMs, span.to + MEETING_TURN_LIMITS.marginMs, MEETING_TURN_LIMITS.turnsPerAnswer],
  );
  if (turns.rows.length === 0) return [];
  const cipher = await userCipher(pool, user.id);
  const own = user.name.trim().toLowerCase();
  return turns.rows
    .map((turn) => ({ speaker: cipher.open(turn.speaker), from: turn.started_at.getTime(), to: turn.ended_at.getTime() }))
    .filter((turn) => turn.speaker.trim() !== "" && turn.speaker.trim().toLowerCase() !== own);
}
