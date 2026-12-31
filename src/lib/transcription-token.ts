import { requireZeroRetention } from "./app-keys";
import { requireEndToEnd } from "./e2e-keys";
import { elevenLabsSettings, keytermsForUser, singleUseToken, SPEECH_TO_TEXT_URL } from "./elevenlabs";
import { badRequest, HttpError } from "./errors";
import { json, readJsonBody, type AppRouteInput } from "./http";
import { REALTIME_SAMPLE_RATE, realtimeUrl } from "./dictation/realtime";

export type TranscriptionMode = "batch" | "realtime";

export const TOKEN_LIFETIME_SECONDS = 15 * 60;
const LANGUAGE_PATTERN = /^[a-z]{2}$/;
const DEFAULT_LANGUAGE = "pt";

function modeOf(value: unknown): TranscriptionMode {
  if (value === "batch" || value === "realtime") return value;
  throw badRequest("Informe mode: batch ou realtime.", "invalid-mode");
}

function languageOf(value: unknown): string {
  return typeof value === "string" && LANGUAGE_PATTERN.test(value) ? value : DEFAULT_LANGUAGE;
}

export async function transcriptionTokenHandler({ request, user, pool }: AppRouteInput<unknown>): Promise<Response> {
  requireEndToEnd(user);
  const body = (await readJsonBody(request)) as { mode?: unknown; language?: unknown; retention?: unknown };
  const mode = modeOf(body?.mode);
  requireZeroRetention(body?.retention);
  const language = languageOf(body?.language);
  const settings = elevenLabsSettings();
  if (!settings) throw new HttpError(503, "transcriber-unavailable", "A transcrição não está configurada neste servidor.");
  const token = await singleUseToken(settings.apiKey, mode === "batch" ? "batch_scribe" : "realtime_scribe");
  if (!token) throw new HttpError(502, "transcriber-refused", "Não consegui abrir a transcrição agora. Tente de novo.");
  const keyterms = await keytermsForUser(pool, user.id);
  if (mode === "realtime") {
    return json({ provider: "elevenlabs", mode, retention: "zero", url: realtimeUrl(token, language, keyterms, "vad"), sampleRate: REALTIME_SAMPLE_RATE, expiresInSeconds: TOKEN_LIFETIME_SECONDS });
  }
  return json({ provider: "elevenlabs", mode, retention: "zero", url: SPEECH_TO_TEXT_URL, token, model: settings.model, language, keyterms, expiresInSeconds: TOKEN_LIFETIME_SECONDS });
}
