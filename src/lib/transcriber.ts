import { DEFAULT_TRANSCRIBE_MODEL, GATEWAY_OPENAI_BASE_URL } from "./config";

export type TranscriptionInput = { audio: Uint8Array; mime: string; language: string; durationMs?: number };

export interface Transcriber {
  readonly id: string;
  transcribe(input: TranscriptionInput): Promise<string>;
}

export type FetchLike = (input: string, init: RequestInit) => Promise<Response>;

export const NO_SPEECH_SENTINEL = "[sem fala]";

const TRANSCRIBE_TIMEOUT_MS = 120_000;
const MIN_OUTPUT_TOKENS = 2048;
const MAX_OUTPUT_TOKENS = 8192;
const LOWEST_EXPECTED_BYTES_PER_SECOND = 1500;
const TOKENS_PER_SPOKEN_SECOND = 8;
const REFUSAL_MAX_CHARS = 300;

export const SILENT_BYTES_PER_SECOND = 500;
export const SILENT_RATE_MIN_DURATION_MS = 2000;
export const SHORT_ANSWER_MAX_WORDS = 6;

const LANGUAGE_NAMES: Record<string, string> = {
  pt: "português do Brasil",
  en: "inglês",
  es: "espanhol",
};

export function transcriptionInstruction(language: string): string {
  const expected = LANGUAGE_NAMES[language] ?? language;
  return [
    "Você é um transcritor. Transcreva literalmente o áudio em anexo, palavra por palavra, no idioma em que foi falado.",
    `O idioma mais provável é ${expected}, mas se a fala estiver em outro idioma, transcreva nesse idioma, sem traduzir.`,
    "Responda só com o texto falado. Não resuma, não comente, não explique, não corrija o que foi dito e não invente nem complete o que não deu para ouvir.",
    "Não descreva música, ruído nem silêncio, e não identifique quem fala.",
    `Muitos trechos não têm fala nenhuma. Silêncio, ruído de fundo, chiado, digitação, música ou respiração sem palavras devem devolver exatamente ${NO_SPEECH_SENTINEL} e nada mais.`,
    "É proibido preencher trecho mudo com saudação, agradecimento, despedida ou qualquer frase provável. Só escreva palavras que você realmente ouviu no áudio.",
    `Na dúvida entre fala e ruído, responda ${NO_SPEECH_SENTINEL}.`,
  ].join(" ");
}

function mediaTypeForMime(mime: string): string {
  const base = mime.split(";")[0]?.trim().toLowerCase() ?? "";
  return base.startsWith("audio/") ? base : "audio/webm";
}

function extensionForMediaType(mediaType: string): string {
  if (mediaType.includes("ogg")) return "ogg";
  if (mediaType.includes("mp4") || mediaType.includes("m4a")) return "m4a";
  if (mediaType.includes("mpeg")) return "mp3";
  if (mediaType.includes("wav")) return "wav";
  if (mediaType.includes("flac")) return "flac";
  return "webm";
}

export function outputTokenLimit(audioBytes: number): number {
  const longestSeconds = Math.ceil(audioBytes / LOWEST_EXPECTED_BYTES_PER_SECOND);
  return Math.min(MAX_OUTPUT_TOKENS, Math.max(MIN_OUTPUT_TOKENS, longestSeconds * TOKENS_PER_SPOKEN_SECOND));
}

function foldForMatching(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

const REFUSAL_OPENINGS = [
  /^(desculpe|desculpa|sinto muito|lamento|infelizmente)\b/,
  /^nao (consigo|posso|consegui|pude|foi possivel|e possivel|ha|tenho|recebi|encontrei|identifiquei)\b/,
  /^(i am|i'm|im) (sorry|unable|not able)\b/,
  /^(sorry|unfortunately)\b/,
  /^i (cannot|can't|cant|could not|couldn't|am unable|do not|don't)\b/,
  /^(como|as) (um |uma |an? )?(modelo|ia|inteligencia artificial|assistente|ai|language model)\b/,
  /^(o|este|esse) (audio|arquivo|trecho) (fornecido |enviado |anexado |em anexo )?(nao|esta|parece|contem|so contem)\b/,
  /^(the|this) (audio|file|recording|clip) (provided |attached )?(does not|doesn't|is|appears|contains|seems)\b/,
  /^(there is|there's) no (speech|audio|spoken)\b/,
  /^(nao ha|nenhuma|nenhum) (fala|audio|conteudo|dialogo)\b/,
];

const REFUSAL_SUBJECTS =
  /(transcr\w*|audio (fornecido|enviado|anexado|em anexo|provided|attached|file|files|clip)|arquivo de audio|provided audio|attached audio|no speech|sem fala|nenhuma fala|fala (compreensivel|audivel|inteligivel)|spoken (content|words)|conteudo falado)/;

export function looksLikeRefusal(text: string): boolean {
  const folded = foldForMatching(text);
  if (!folded || folded.length > REFUSAL_MAX_CHARS) return false;
  if (!REFUSAL_OPENINGS.some((pattern) => pattern.test(folded))) return false;
  return REFUSAL_SUBJECTS.test(folded);
}

const SENTINEL_PATTERN = /[\[(]\s*sem\s+fala\s*[\])]/gi;
const BARE_SENTINEL_PATTERN = /^["'`*_\s]*sem\s+fala[."'`*_\s]*$/i;

export function cleanTranscription(raw: string): string {
  const withoutSentinel = raw.replace(SENTINEL_PATTERN, " ").replace(/\s+/g, " ").trim();
  if (!withoutSentinel || BARE_SENTINEL_PATTERN.test(withoutSentinel)) return "";
  if (!/[\p{L}\p{N}]/u.test(withoutSentinel)) return "";
  if (looksLikeRefusal(withoutSentinel)) return "";
  return withoutSentinel;
}

export function sizeLooksSilent(audioBytes: number, durationMs: number | undefined): boolean {
  if (durationMs === undefined || !Number.isFinite(durationMs) || durationMs < SILENT_RATE_MIN_DURATION_MS) return false;
  return audioBytes / (durationMs / 1000) < SILENT_BYTES_PER_SECOND;
}

export function isShortAnswer(text: string): boolean {
  const words = text.split(/\s+/).filter((word) => /[\p{L}\p{N}]/u.test(word));
  return words.length <= SHORT_ANSWER_MAX_WORDS;
}

export function looksInventedOverSilence(text: string, audioBytes: number, durationMs: number | undefined): boolean {
  return text.length > 0 && sizeLooksSilent(audioBytes, durationMs) && isShortAnswer(text);
}

type ChatCompletionPayload = {
  choices?: { finish_reason?: unknown; message?: { content?: unknown } }[];
};

function contentText(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  return content
    .map((part) => (part && typeof part === "object" && typeof (part as { text?: unknown }).text === "string" ? (part as { text: string }).text : ""))
    .join("");
}

export function gatewayChatTranscriber(options: {
  apiKey: string;
  model: string;
  baseUrl?: string;
  fetchImpl?: FetchLike;
}): Transcriber {
  const baseUrl = (options.baseUrl ?? GATEWAY_OPENAI_BASE_URL).replace(/\/+$/, "");
  const fetchImpl: FetchLike = options.fetchImpl ?? ((input, init) => fetch(input, init));
  return {
    id: options.model,
    async transcribe({ audio, mime, language, durationMs }) {
      const mediaType = mediaTypeForMime(mime);
      const response = await fetchImpl(`${baseUrl}/chat/completions`, {
        method: "POST",
        headers: { authorization: `Bearer ${options.apiKey}`, "content-type": "application/json" },
        body: JSON.stringify({
          model: options.model,
          temperature: 0,
          max_tokens: outputTokenLimit(audio.byteLength),
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: transcriptionInstruction(language) },
                {
                  type: "file",
                  file: {
                    data: Buffer.from(audio).toString("base64"),
                    media_type: mediaType,
                    filename: `trecho.${extensionForMediaType(mediaType)}`,
                  },
                },
              ],
            },
          ],
        }),
        signal: AbortSignal.timeout(TRANSCRIBE_TIMEOUT_MS),
      });
      if (!response.ok) {
        const detail = (await response.text().catch(() => "")).slice(0, 300);
        throw new Error(`Transcrição recusada (${response.status}): ${detail}`);
      }
      const payload = (await response.json()) as ChatCompletionPayload;
      const choice = payload.choices?.[0];
      if (!choice) throw new Error("Transcrição veio sem resposta do modelo.");
      const raw = contentText(choice.message?.content);
      if (!raw.trim() && choice.finish_reason !== "stop") {
        throw new Error(`Transcrição veio vazia (${String(choice.finish_reason ?? "sem motivo")}).`);
      }
      if (choice.finish_reason === "length") {
        throw new Error("Transcrição cortada pelo limite de tamanho da resposta.");
      }
      const text = cleanTranscription(raw);
      return looksInventedOverSilence(text, audio.byteLength, durationMs) ? "" : text;
    },
  };
}

export function configuredTranscriber(env: Record<string, string | undefined> = process.env): Transcriber | null {
  const apiKey = env.AI_GATEWAY_API_KEY?.trim();
  if (!apiKey) return null;
  return gatewayChatTranscriber({
    apiKey,
    model: env.AVEIA_TRANSCRIBE_MODEL?.trim() || DEFAULT_TRANSCRIBE_MODEL,
    baseUrl: env.AVEIA_TRANSCRIBE_BASE_URL?.trim() || undefined,
  });
}
