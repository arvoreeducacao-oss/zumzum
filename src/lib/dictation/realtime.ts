import type { Pool } from "pg";
import { keytermsForUser, singleUseToken, usesElevenLabs } from "../elevenlabs";

const REALTIME_URL = "wss://api.us.elevenlabs.io/v1/speech-to-text/realtime";
export const REALTIME_MODEL = "scribe_v3_live";
export const REALTIME_SAMPLE_RATE = 16000;

export type RealtimeSession = { url: string; sampleRate: number };

export type CommitStrategy = "manual" | "vad";
const PAUSE_SECONDS = "0.6";

export function realtimeUrl(token: string, language: string, keyterms: string[], commit: CommitStrategy = "manual"): string {
  const query = new URLSearchParams({
    model_id: REALTIME_MODEL,
    token,
    audio_format: `pcm_${REALTIME_SAMPLE_RATE}`,
    commit_strategy: commit,
    language_code: language,
    enable_logging: "false",
  });
  if (commit === "vad") query.set("vad_silence_threshold_secs", PAUSE_SECONDS);
  for (const term of keyterms) query.append("keyterms", term);
  return `${REALTIME_URL}?${query.toString()}`;
}

export async function realtimeSession(pool: Pool, userId: string, language: string, commit: CommitStrategy = "manual", fetcher: typeof fetch = fetch): Promise<RealtimeSession | null> {
  const settings = await usesElevenLabs(pool, userId);
  if (!settings) return null;
  const token = await singleUseToken(settings.apiKey, "realtime_scribe", fetcher);
  if (!token) return null;
  return { url: realtimeUrl(token, language, await keytermsForUser(pool, userId), commit), sampleRate: REALTIME_SAMPLE_RATE };
}
