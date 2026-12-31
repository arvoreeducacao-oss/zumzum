import { LIMITS } from "../config";
import { transcriberForUser } from "../elevenlabs";
import { glossaryForUser } from "../glossary";
import { badRequest, HttpError, notFound } from "../errors";
import { isUuid, json, readJsonBody, type AppRouteInput } from "../http";
import { cleanTranscription, looksInventedOverSilence } from "../transcriber";
import { countWords, finishDictation, gatewayDictationModel, type DictationMode } from "./cleanup";
import { dictationStats, forgetDictation, listDictations, saveDictation } from "./history";
import { realtimeSession } from "./realtime";
import { loadDictationPreferences, parseDictationPatch, saveDictationPreferences } from "./preferences";

const MAX_APP_CHARS = 80;
const MULTIPART_OVERHEAD_BYTES = 64 * 1024;
const LANGUAGE_PATTERN = /^[a-z]{2}$/;

function field(form: FormData, name: string): string {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
}

async function readDictationForm(request: Request): Promise<FormData> {
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > LIMITS.dictationAudioBytes + MULTIPART_OVERHEAD_BYTES) {
    throw new HttpError(413, "too-large", "O ditado passou do tamanho permitido.");
  }
  try {
    return await request.formData();
  } catch {
    throw badRequest("Mande o áudio como multipart/form-data, no campo audio.");
  }
}

function languageOf(value: string): string {
  return LANGUAGE_PATTERN.test(value) ? value : "pt";
}

async function transcribeAudio(audio: FormDataEntryValue | null, pool: AppRouteInput<unknown>["pool"], userId: string, language: string, durationMs: number): Promise<string> {
  if (!(audio instanceof Blob) || audio.size === 0) throw badRequest("Faltou o áudio do ditado.");
  if (audio.size > LIMITS.dictationAudioBytes) throw new HttpError(413, "too-large", "O ditado passou do tamanho permitido.");
  const transcriber = await transcriberForUser(pool, userId);
  if (!transcriber) throw new HttpError(503, "no-transcriber", "O servidor não tem como transformar o áudio em texto agora.");
  const bytes = new Uint8Array(await audio.arrayBuffer());
  let raw: string;
  try {
    raw = cleanTranscription(await transcriber.transcribe({ audio: bytes, mime: audio.type || "audio/wav", language, durationMs }));
  } catch (error) {
    console.error("[aveia] transcrição do ditado falhou", error);
    throw new HttpError(502, "transcription-failed", "Não consegui transformar o áudio em texto. Tente de novo.");
  }
  return looksInventedOverSilence(raw, bytes.byteLength, durationMs) ? "" : raw;
}

export async function dictationSessionHandler({ request, user, pool }: AppRouteInput<unknown>): Promise<Response> {
  const body = (await readJsonBody(request).catch(() => ({}))) as { language?: unknown; commit?: unknown };
  const realtime = await realtimeSession(pool, user.id, languageOf(typeof body.language === "string" ? body.language : ""), body.commit === "vad" ? "vad" : "manual");
  return json({ realtime });
}

async function preferencesFor(pool: AppRouteInput<unknown>["pool"], userId: string) {
  const [stored, glossary] = await Promise.all([loadDictationPreferences(pool, userId), glossaryForUser(pool, userId)]);
  return { ...stored, dictionary: [...new Set([...stored.dictionary, ...glossary.map((entry) => entry.term)])] };
}

export async function cleanDictationHandler({ request, user, pool }: AppRouteInput<unknown>): Promise<Response> {
  const body = (await readJsonBody(request)) as { text?: unknown; app?: unknown };
  const raw = typeof body.text === "string" ? cleanTranscription(body.text.trim().slice(0, LIMITS.dictationSelectionChars)) : "";
  if (!raw) throw badRequest("Faltou o texto do ditado.");
  const app = typeof body.app === "string" ? body.app.replace(/\s+/g, " ").trim().slice(0, MAX_APP_CHARS) : "";
  const text = await finishDictation({ raw, mode: "dictate", selection: "", app, ownerName: user.name, preferences: await preferencesFor(pool, user.id), model: gatewayDictationModel() });
  return json({ text });
}

export async function dictateHandler({ request, user, pool }: AppRouteInput<unknown>): Promise<Response> {
  const started = performance.now();
  const form = await readDictationForm(request);
  const mode: DictationMode = field(form, "mode") === "command" ? "command" : "dictate";
  const selection = field(form, "selection").slice(0, LIMITS.dictationSelectionChars);
  const app = field(form, "app").replace(/\s+/g, " ").trim().slice(0, MAX_APP_CHARS);
  const durationMs = Math.max(0, Math.min(Number.parseInt(field(form, "ms"), 10) || 0, 60 * 60 * 1000));
  const language = languageOf(field(form, "language"));
  const heard = field(form, "text").trim().slice(0, LIMITS.dictationSelectionChars);
  const raw = heard ? cleanTranscription(heard) : await transcribeAudio(form.get("audio"), pool, user.id, language, durationMs);
  if (!raw) throw new HttpError(422, "no-speech", "Não ouvi nada.");
  const transcribed = performance.now();

  const preferences = await preferencesFor(pool, user.id);
  const model = gatewayDictationModel();
  const ready = mode === "dictate" ? field(form, "cleaned").trim().slice(0, LIMITS.dictationSelectionChars) : "";
  const text = ready || (await finishDictation({ raw, mode, selection, app, ownerName: user.name, preferences, model }));
  const cleaned = performance.now();
  const words = countWords(text);
  const id = await saveDictation(pool, user.id, { mode, app, raw, text, words, durationMs, model: model?.id ?? null });
  const transcriptionMs = Math.round(transcribed - started);
  const cleanupMs = Math.round(cleaned - transcribed);
  console.log(`[aveia] ditado ${id}: ${heard ? "texto ao vivo" : "áudio"} ${transcriptionMs} ms, arrumação ${ready ? "adiantada" : `${cleanupMs} ms`}, ${words} palavras`);
  const response = json({ id, text, raw, mode, words });
  response.headers.set("Server-Timing", `transcricao;dur=${transcriptionMs}, arrumacao;dur=${cleanupMs}`);
  return response;
}

export async function dictationPreferencesHandler({ request, user, pool }: AppRouteInput<unknown>): Promise<Response> {
  if (request.method === "GET") return json({ dictation: await loadDictationPreferences(pool, user.id) });
  const patch = parseDictationPatch(await readJsonBody(request));
  return json({ dictation: await saveDictationPreferences(pool, user.id, patch) });
}

export async function dictationHistoryHandler({ user, pool }: AppRouteInput<unknown>): Promise<Response> {
  const [dictations, stats] = await Promise.all([listDictations(pool, user.id), dictationStats(pool, user.id)]);
  return json({ dictations, stats });
}

export async function forgetDictationHandler({ user, params, pool }: AppRouteInput<{ id: string }>): Promise<Response> {
  if (!isUuid(params.id) || !(await forgetDictation(pool, user.id, params.id))) throw notFound("Não encontrei esse ditado.");
  return json({ ok: true });
}
