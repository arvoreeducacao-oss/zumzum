import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { meetingCipher, openStoredBytes } from "./content";
import { dropEchoedMicLines, micRangeTouchedBy } from "./echo";
import type { AudioSource } from "./meetings";
import type { Transcriber } from "./transcriber";

export type ChunkInput = {
  meetingId: string;
  source: AudioSource;
  at: number;
  audio: Uint8Array;
  mime: string;
  speaker: string;
  durationMs?: number;
};

export type ChunkOutcome = {
  status: "transcribed" | "pending";
  duplicate: boolean;
  text: string | null;
};

type ChunkRow = {
  id: number;
  state: "pending" | "transcribed" | "failed";
  file_path: string | null;
  mime: string;
};

export function pendingAudioDirectory(dataDir: string): string {
  return path.join(dataDir, "pending-audio");
}

function chunkFilePath(dataDir: string, meetingId: string, source: AudioSource, at: number): string {
  return path.join(pendingAudioDirectory(dataDir), meetingId, `${source}-${at}.audio`);
}

export function chunkLineKey(source: AudioSource, at: number): string {
  return `audio:${source}:${at}`;
}

async function removeFileQuietly(filePath: string | null): Promise<void> {
  if (!filePath) return;
  await unlink(filePath).catch(() => {});
}

async function transcribeStoredChunk(
  pool: Pool,
  transcriber: Transcriber,
  chunk: { id: number; meetingId: string; source: AudioSource; at: number; mime: string; filePath: string | null; speaker: string; durationMs?: number },
  audio: Uint8Array,
): Promise<ChunkOutcome> {
  try {
    const text = await transcriber.transcribe({ audio, mime: chunk.mime, language: "pt", durationMs: chunk.durationMs });
    if (text) {
      const cipher = await meetingCipher(pool, chunk.meetingId);
      await pool.query(
        `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text)
         VALUES ($1, $2, to_timestamp($3::double precision / 1000), $4, $5, $6)
         ON CONFLICT (meeting_id, key) DO UPDATE SET text = EXCLUDED.text, updated_at = now()`,
        [chunk.meetingId, chunkLineKey(chunk.source, chunk.at), chunk.at, chunk.source, cipher.label(chunk.speaker), cipher.seal(text)],
      );
      await dropEchoedMicLines(pool, chunk.meetingId, micRangeTouchedBy(chunk.source, chunk.at)).catch((error) =>
        console.error(`[aveia] não consegui tirar o eco do microfone em ${chunk.meetingId}`, error),
      );
    }
    await pool.query(
      `UPDATE audio_chunks SET state = 'transcribed', file_path = NULL, error = NULL,
         attempts = attempts + 1, updated_at = now() WHERE id = $1`,
      [chunk.id],
    );
    await removeFileQuietly(chunk.filePath);
    return { status: "transcribed", duplicate: false, text };
  } catch (error) {
    await pool.query(
      "UPDATE audio_chunks SET attempts = attempts + 1, error = $2, updated_at = now() WHERE id = $1",
      [chunk.id, (error instanceof Error ? error.message : String(error)).slice(0, 500)],
    );
    return { status: "pending", duplicate: false, text: null };
  }
}

async function keepChunkForRetry(pool: Pool, meetingId: string, chunkId: number, filePath: string, audio: Uint8Array): Promise<void> {
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, (await meetingCipher(pool, meetingId)).sealBytes(audio));
  await pool.query("UPDATE audio_chunks SET file_path = $2, updated_at = now() WHERE id = $1", [chunkId, filePath]);
}

export async function ingestAudioChunk(
  pool: Pool,
  input: ChunkInput,
  transcriber: Transcriber | null,
  dataDir: string,
): Promise<ChunkOutcome> {
  const inserted = await pool.query<{ id: number }>(
    `INSERT INTO audio_chunks (meeting_id, source, at, mime, bytes)
     VALUES ($1, $2, $3, $4, $5)
     ON CONFLICT (meeting_id, source, at) DO NOTHING
     RETURNING id`,
    [input.meetingId, input.source, input.at, input.mime.slice(0, 100), input.audio.byteLength],
  );
  const filePath = chunkFilePath(dataDir, input.meetingId, input.source, input.at);
  let chunkId = inserted.rows[0]?.id;
  if (chunkId === undefined) {
    const existing = await pool.query<ChunkRow>(
      "SELECT id, state, file_path, mime FROM audio_chunks WHERE meeting_id = $1 AND source = $2 AND at = $3",
      [input.meetingId, input.source, input.at],
    );
    const row = existing.rows[0];
    if (!row) throw new Error("Trecho de áudio sumiu durante a gravação.");
    if (row.state === "transcribed") return { status: "transcribed", duplicate: true, text: null };
    if (row.file_path) return { status: "pending", duplicate: true, text: null };
    chunkId = row.id;
  }
  if (!transcriber) {
    await keepChunkForRetry(pool, input.meetingId, chunkId, filePath, input.audio);
    return { status: "pending", duplicate: false, text: null };
  }
  const outcome = await transcribeStoredChunk(
    pool,
    transcriber,
    {
      id: chunkId,
      meetingId: input.meetingId,
      source: input.source,
      at: input.at,
      mime: input.mime,
      filePath: null,
      speaker: input.speaker,
      durationMs: input.durationMs,
    },
    input.audio,
  );
  if (outcome.status === "pending") await keepChunkForRetry(pool, input.meetingId, chunkId, filePath, input.audio);
  return outcome;
}

export async function countPendingChunks(pool: Pool, meetingId: string): Promise<number> {
  const result = await pool.query<{ total: number }>(
    "SELECT count(*)::int AS total FROM audio_chunks WHERE meeting_id = $1 AND state = 'pending'",
    [meetingId],
  );
  return result.rows[0]?.total ?? 0;
}

export const AUTO_RETRY_MAX_ATTEMPTS = 3;
const REPROCESS_CONCURRENCY = 4;

export async function countRetryableChunks(pool: Pool, meetingId: string, maxAttempts: number = AUTO_RETRY_MAX_ATTEMPTS): Promise<number> {
  const result = await pool.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM audio_chunks
     WHERE meeting_id = $1 AND state = 'pending' AND file_path IS NOT NULL AND attempts < $2`,
    [meetingId, maxAttempts],
  );
  return result.rows[0]?.total ?? 0;
}

export async function reprocessPendingChunks(
  pool: Pool,
  meetingId: string,
  transcriber: Transcriber | null,
  speakerFor: (source: AudioSource) => string,
): Promise<{ transcribed: number; stillPending: number }> {
  const pending = await pool.query<{ id: number; source: AudioSource; at: number; mime: string; file_path: string | null }>(
    `SELECT id, source, at, mime, file_path FROM audio_chunks
     WHERE meeting_id = $1 AND state = 'pending' ORDER BY at`,
    [meetingId],
  );
  if (!transcriber) return { transcribed: 0, stillPending: pending.rows.length };
  let transcribed = 0;
  let stillPending = 0;
  const queue = [...pending.rows];
  const cipher = queue.length > 0 ? await meetingCipher(pool, meetingId) : null;
  const worker = async () => {
    for (let row = queue.shift(); row; row = queue.shift()) {
      const filePath = row.file_path;
      const stored = filePath ? await readFile(filePath).catch(() => null) : null;
      const audio = stored && cipher ? openStoredBytes(cipher, stored, `${meetingId} chunk ${row.id}`) : null;
      if (!filePath || !audio) {
        stillPending += 1;
        continue;
      }
      const outcome = await transcribeStoredChunk(
        pool,
        transcriber,
        {
          id: row.id,
          meetingId,
          source: row.source,
          at: row.at,
          mime: row.mime,
          filePath,
          speaker: speakerFor(row.source),
        },
        audio,
      );
      if (outcome.status === "transcribed") transcribed += 1;
      else stillPending += 1;
      await pool.query("UPDATE meetings SET updated_at = now() WHERE id = $1 AND state = 'summarizing'", [meetingId]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(REPROCESS_CONCURRENCY, queue.length) }, worker));
  return { transcribed, stillPending };
}
