import type { Pool } from "pg";
import { glossaryForUser, keytermsEnabled, toKeyterms } from "./glossary";
import { loadPreferences } from "./preferences";
import { groupWords, type ScribeWord, type Utterance } from "./scribe-words";
import { configuredTranscriber, type FetchLike, type Transcriber } from "./transcriber";

export { groupWords, type ScribeWord, type Utterance };

export const SPEECH_TO_TEXT_URL = "https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false";
const SINGLE_USE_TOKEN_URL = "https://api.elevenlabs.io/v1/single-use-token";
const SINGLE_USE_TOKEN_TIMEOUT_MS = 10_000;
const DEFAULT_MODEL = "scribe_v3";
const SEGMENT_TIMEOUT_MS = 120_000;
const FILE_TIMEOUT_MS = 20 * 60 * 1000;

type Env = Record<string, string | undefined>;

export type ElevenLabsSettings = { apiKey: string; model: string };

export type SingleUseKind = "batch_scribe" | "realtime_scribe";

export function elevenLabsModel(env: Env = process.env): string {
  return env.ELEVENLABS_MODEL?.trim() || DEFAULT_MODEL;
}

export function elevenLabsSettings(env: Env = process.env): ElevenLabsSettings | null {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  if (!apiKey) return null;
  return { apiKey, model: elevenLabsModel(env) };
}

function extensionFor(mime: string): string {
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mp4")) return "m4a";
  if (mime.includes("wav")) return "wav";
  if (mime.includes("flac")) return "flac";
  if (mime.includes("mpeg") || mime.includes("mp3")) return "mp3";
  return "webm";
}

async function scribe(
  settings: ElevenLabsSettings,
  input: { audio: Uint8Array; mime: string; language: string; diarize: boolean; keyterms?: string[] },
  fetchImpl: FetchLike,
): Promise<{ text: string; words: ScribeWord[] }> {
  const form = new FormData();
  form.set("model_id", settings.model);
  form.set("language_code", input.language);
  form.set("tag_audio_events", "false");
  for (const keyterm of input.keyterms ?? []) form.append("keyterms", keyterm);
  if (input.diarize) {
    form.set("diarize", "true");
    form.set("timestamps_granularity", "word");
  }
  const mime = input.mime.split(";")[0]!.trim() || "audio/webm";
  form.set("file", new Blob([Buffer.from(input.audio)], { type: mime }), `audio.${extensionFor(mime)}`);
  const response = await fetchImpl(SPEECH_TO_TEXT_URL, {
    method: "POST",
    headers: { "xi-api-key": settings.apiKey },
    body: form,
    signal: AbortSignal.timeout(input.diarize ? FILE_TIMEOUT_MS : SEGMENT_TIMEOUT_MS),
  });
  if (!response.ok) {
    const detail = (await response.text().catch(() => "")).slice(0, 300);
    throw new Error(`A ElevenLabs recusou o áudio (${response.status}): ${detail}`);
  }
  const payload = (await response.json()) as { text?: unknown; words?: unknown };
  return {
    text: typeof payload.text === "string" ? payload.text : "",
    words: Array.isArray(payload.words) ? (payload.words as ScribeWord[]) : [],
  };
}

export function elevenLabsTranscriber(settings: ElevenLabsSettings, fetchImpl: FetchLike = fetch, keyterms: string[] = []): Transcriber {
  return {
    id: `elevenlabs:${settings.model}`,
    async transcribe({ audio, mime, language }) {
      const answer = await scribe(settings, { audio, mime, language, diarize: false, keyterms }, fetchImpl);
      const text = answer.text.replace(/\s+/g, " ").trim();
      return /[\p{L}\p{N}]/u.test(text) ? text : "";
    },
  };
}

export async function separateSpeakers(
  settings: ElevenLabsSettings,
  input: { audio: Uint8Array; mime: string; language: string; keyterms?: string[] },
  fetchImpl: FetchLike = fetch,
): Promise<Utterance[]> {
  return groupWords((await scribe(settings, { ...input, diarize: true }, fetchImpl)).words);
}

export async function usesElevenLabs(pool: Pool, userId: string, env: Env = process.env): Promise<ElevenLabsSettings | null> {
  const settings = elevenLabsSettings(env);
  if (!settings) return null;
  return (await loadPreferences(pool, userId)).transcriber === "elevenlabs" ? settings : null;
}

export async function keytermsForUser(pool: Pool, userId: string, env: Env = process.env): Promise<string[]> {
  if (!keytermsEnabled(env)) return [];
  return toKeyterms(await glossaryForUser(pool, userId));
}

export async function transcriberForUser(pool: Pool, userId: string, env: Env = process.env): Promise<Transcriber | null> {
  const settings = await usesElevenLabs(pool, userId, env);
  return settings ? elevenLabsTranscriber(settings, fetch, await keytermsForUser(pool, userId, env)) : configuredTranscriber(env);
}

export async function singleUseToken(apiKey: string, kind: SingleUseKind, fetcher: typeof fetch = fetch): Promise<string | null> {
  try {
    const response = await fetcher(`${SINGLE_USE_TOKEN_URL}/${kind}`, { method: "POST", headers: { "xi-api-key": apiKey }, signal: AbortSignal.timeout(SINGLE_USE_TOKEN_TIMEOUT_MS) });
    if (!response.ok) {
      console.error(`[aveia] elevenlabs refused a ${kind} token (${response.status})`);
      return null;
    }
    const body = (await response.json()) as { token?: unknown };
    return typeof body.token === "string" && body.token ? body.token : null;
  } catch (error) {
    console.error(`[aveia] could not get a ${kind} token`, error);
    return null;
  }
}
