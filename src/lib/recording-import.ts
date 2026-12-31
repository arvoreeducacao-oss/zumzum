import type { Pool } from "pg";
import { IMPORT_SEGMENT_MIME, splitImportedAudio, UnreadableAudioError, type SplitAudio } from "./audio-import";
import { ingestAudioChunk } from "./chunks";
import { LIMITS } from "./config";
import { badRequest } from "./errors";
import { createMeeting, endMeeting, moveMeetingToTrash, type AudioSource } from "./meetings";
import { dataDirectory } from "./paths";
import { chunkSpeaker, summarizeInBackground } from "./route-helpers";
import { refuseOpenRecording } from "./sealed-guard";
import type { User } from "./users";

const IMPORTED_SOURCES: AudioSource[] = ["mic"];
const OLDEST_START_MS = 30 * 24 * 60 * 60 * 1000;

export const ACCEPTED_RECORDING_TYPE = /^(audio\/[a-z0-9.+-]+|video\/(mp4|3gpp|quicktime)|application\/octet-stream)(;.*)?$/i;

export type RecordingImportOptions = { startedAt?: string | null; title?: string | null };

function readStartedAt(raw: string | null | undefined, durationMs: number, now: number): number {
  const given = Number(raw);
  if (raw && Number.isSafeInteger(given) && given <= now && given >= now - OLDEST_START_MS) return given;
  return now - durationMs;
}

export async function importRecording(pool: Pool, user: User, audio: Uint8Array, options: RecordingImportOptions = {}): Promise<string> {
  refuseOpenRecording(user);
  if (audio.byteLength === 0) throw badRequest("O áudio veio vazio.", "empty-audio");
  let split: SplitAudio;
  try {
    split = await splitImportedAudio(audio);
  } catch (error) {
    if (error instanceof UnreadableAudioError) throw badRequest(error.message, "unreadable-audio");
    throw error;
  }
  try {
    return await ingestImportedSegments(pool, user, split, options);
  } finally {
    await split.release();
  }
}

async function ingestImportedSegments(pool: Pool, user: User, split: SplitAudio, options: RecordingImportOptions): Promise<string> {
  if (split.segments.length === 0) throw badRequest("Não achei som nesse arquivo.", "unreadable-audio");
  const startedAt = readStartedAt(options.startedAt, split.durationMs, Date.now());
  const title = (options.title ?? "").trim().slice(0, LIMITS.titleChars);
  const id = await createMeeting(pool, {
    ownerId: user.id,
    title: title || "Nova gravação",
    source: "audio",
    audioSources: IMPORTED_SOURCES,
    now: new Date(startedAt),
  });
  const speaker = chunkSpeaker({ source: "audio", ownerName: user.name, audioSources: IMPORTED_SOURCES }, "mic");
  const endedAt = new Date(startedAt + split.durationMs);
  try {
    for (const segment of split.segments) {
      const audio = await segment.read();
      const at = startedAt + segment.offsetMs;
      await ingestAudioChunk(pool, { meetingId: id, source: "mic", at, audio, mime: IMPORT_SEGMENT_MIME, durationMs: segment.durationMs, speaker }, null, dataDirectory());
    }
  } catch (error) {
    await endMeeting(pool, id, "stopped", endedAt).catch(() => false);
    await moveMeetingToTrash(pool, id).catch(() => undefined);
    throw error;
  }
  if (await endMeeting(pool, id, "stopped", endedAt)) summarizeInBackground(pool, id, user.name);
  return id;
}
