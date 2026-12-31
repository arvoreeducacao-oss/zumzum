import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";

const run = promisify(execFile);

export const IMPORT_SEGMENT_SECONDS = 120;
export const IMPORT_SEGMENT_MIME = "audio/mp4";

const COPYABLE_CODECS = new Set(["aac"]);
const TOOL_TIMEOUT_MS = 90_000;
const TOOL_OUTPUT_BYTES = 4 * 1024 * 1024;

export type AudioProbe = { codec: string; durationMs: number };

export type AudioSegment = { offsetMs: number; durationMs: number; read: () => Promise<Uint8Array> };

export type SplitAudio = { durationMs: number; segments: AudioSegment[]; release: () => Promise<void> };

export class UnreadableAudioError extends Error {}

export function parseProbe(raw: string): AudioProbe | null {
  let parsed: { streams?: { codec_type?: string; codec_name?: string; duration?: string }[]; format?: { duration?: string } };
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const stream = parsed.streams?.find((item) => item.codec_type === "audio");
  if (!stream?.codec_name) return null;
  const seconds = Number(parsed.format?.duration ?? stream.duration);
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return { codec: stream.codec_name, durationMs: Math.round(seconds * 1000) };
}

export function segmentArguments(input: string, outputPattern: string, codec: string, segmentSeconds: number = IMPORT_SEGMENT_SECONDS): string[] {
  const encode = COPYABLE_CODECS.has(codec) ? ["-c:a", "copy"] : ["-c:a", "aac", "-b:a", "64k", "-ac", "1"];
  return [
    "-hide_banner",
    "-loglevel",
    "error",
    "-i",
    input,
    "-vn",
    "-map",
    "0:a:0",
    ...encode,
    "-f",
    "segment",
    "-segment_time",
    String(segmentSeconds),
    "-segment_format",
    "mp4",
    "-reset_timestamps",
    "1",
    outputPattern,
  ];
}

export function segmentOffsets(durationMs: number, count: number, segmentSeconds: number = IMPORT_SEGMENT_SECONDS): { offsetMs: number; durationMs: number }[] {
  const segmentMs = segmentSeconds * 1000;
  return Array.from({ length: count }, (_, index) => {
    const offsetMs = index * segmentMs;
    return { offsetMs, durationMs: Math.max(1, Math.min(segmentMs, durationMs - offsetMs)) };
  });
}

async function probe(file: string): Promise<AudioProbe> {
  try {
    const { stdout } = await run("ffprobe", ["-v", "error", "-print_format", "json", "-show_streams", "-show_format", file], {
      timeout: TOOL_TIMEOUT_MS,
      maxBuffer: TOOL_OUTPUT_BYTES,
    });
    const found = parseProbe(stdout);
    if (found) return found;
  } catch (error) {
    console.warn("[aveia] ffprobe could not read the imported audio", error);
  }
  throw new UnreadableAudioError("Não consegui ler esse arquivo de áudio.");
}

export async function splitImportedAudio(audio: Uint8Array): Promise<SplitAudio> {
  const workDir = await mkdtemp(path.join(os.tmpdir(), "aveia-import-"));
  const release = () => rm(workDir, { recursive: true, force: true });
  try {
    const input = path.join(workDir, "input");
    await writeFile(input, audio);
    const found = await probe(input);
    try {
      await run("ffmpeg", segmentArguments(input, path.join(workDir, "part-%04d.m4a"), found.codec), {
        timeout: TOOL_TIMEOUT_MS,
        maxBuffer: TOOL_OUTPUT_BYTES,
      });
    } catch (error) {
      console.warn("[aveia] ffmpeg could not split the imported audio", error);
      throw new UnreadableAudioError("Não consegui ler esse arquivo de áudio.");
    }
    const parts = (await readdir(workDir)).filter((name) => name.startsWith("part-")).sort();
    const offsets = segmentOffsets(found.durationMs, parts.length);
    const sizes = await Promise.all(parts.map(async (name) => (await stat(path.join(workDir, name))).size));
    const segments = parts
      .map((name, index) => ({ ...offsets[index]!, read: async () => new Uint8Array(await readFile(path.join(workDir, name))) }))
      .filter((_segment, index) => sizes[index]! > 0);
    return { durationMs: found.durationMs, segments, release };
  } catch (error) {
    await release();
    throw error;
  }
}
