export const LIMITS = {
  jsonBodyBytes: 256 * 1024,
  captionBatchBytes: 8 * 1024 * 1024,
  captionLinesPerBatch: 5000,
  captionTextChars: 6000,
  audioChunkBytes: 12 * 1024 * 1024,
  callAudioBytes: 96 * 1024 * 1024,
  titleChars: 200,
  myNotesChars: 100_000,
  questionChars: 2000,
  templateContextChars: 4000,
  templateSections: 12,
  templateKeywords: 12,
  transcriptCharsForModel: 480_000,
  abandonedRecordingSeconds: 6 * 60 * 60,
  captionBeatTimeoutSeconds: 45,
  summarizingTimeoutSeconds: 10 * 60,
  summaryResumeSeconds: 5 * 60,
  appAudioTimeoutSeconds: 15 * 60,
  mcpBodyBytes: 64 * 1024,
  mcpBatchMessages: 20,
  mcpListMeetings: 50,
  mcpTranscriptLines: 300,
  mcpSearchResults: 50,
  mcpExcerptChars: 400,
  dictationAudioBytes: 25 * 1024 * 1024,
  dictationSelectionChars: 20_000,
  screenshotBytes: 8 * 1024 * 1024,
  screenshotsPerMeeting: 300,
  screenshotsForNotes: 20,
} as const;

export const DEFAULT_NOTES_MODEL = "anthropic/claude-sonnet-5.5";
export const DEFAULT_DICTATION_MODEL = "deepseek/deepseek-v4.1-flash-fast";
export const DEFAULT_TRANSCRIBE_MODEL = "google/gemini-2.5-flash-lite";
export const GATEWAY_OPENAI_BASE_URL = "https://ai-gateway.vercel.sh/v1";

type Env = Record<string, string | undefined>;

export function allowedDomains(env: Env = process.env): string[] {
  const raw = env.ALLOWED_DOMAINS;
  if (!raw || !raw.trim()) return [];
  return raw
    .split(",")
    .map((domain) => domain.trim().toLowerCase())
    .filter((domain) => domain.length > 0);
}

export function describeDomains(domains: string[]): string {
  if (domains.length === 0) return "";
  if (domains.length === 1) return domains[0]!;
  return `${domains.slice(0, -1).join(", ")} ou ${domains[domains.length - 1]}`;
}

export function notesModelId(env: Env = process.env): string {
  return env.AVEIA_NOTES_MODEL?.trim() || DEFAULT_NOTES_MODEL;
}

export function liveTranscriptionOn(env: Env = process.env): boolean {
  return env.AVEIA_LIVE_TRANSCRIPTION?.trim().toLowerCase() === "on";
}

export function oneMeetingPerCallOn(env: Env = process.env): boolean {
  return env.AVEIA_ONE_MEETING_PER_CALL?.trim().toLowerCase() === "on";
}

export function readsMeetCaptions(env: Env = process.env): boolean {
  return env.AVEIA_MEET_CAPTIONS?.trim().toLowerCase() !== "off";
}

export function dictationModelId(env: Env = process.env): string {
  return env.AVEIA_DICTATION_MODEL?.trim() || DEFAULT_DICTATION_MODEL;
}

export function dictationGatewayKey(env: Env = process.env): string | null {
  return env.AI_GATEWAY_API_KEY_DITADO?.trim() || null;
}

export function hasGatewayKey(env: Env = process.env): boolean {
  return Boolean(env.AI_GATEWAY_API_KEY?.trim());
}

export const DEFAULT_LOGOUT_URL = "/oauth2/sign_out";

export function logoutUrl(env: Env = process.env): string {
  const configured = env.AVEIA_LOGOUT_URL?.trim();
  if (!configured) return DEFAULT_LOGOUT_URL;
  if (/^\/[^/\\]/.test(configured) || /^https:\/\/[^\s]+$/.test(configured)) return configured;
  return DEFAULT_LOGOUT_URL;
}

export function configuredPublicUrl(env: Env = process.env): string | null {
  const configured = env.AVEIA_PUBLIC_URL?.trim();
  return configured ? configured.replace(/\/+$/, "") : null;
}

function httpsOrigin(value: string): string | null {
  try {
    const parsed = new URL(value.trim());
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.origin : null;
  } catch {
    return null;
  }
}

function originOrNull(value: string): string | null {
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

export function publicUrlAliases(env: Env = process.env): string[] {
  const raw = env.AVEIA_PUBLIC_ALIASES;
  if (!raw || !raw.trim()) return [];
  const aliases = raw.split(",").map(httpsOrigin).filter((origin): origin is string => origin !== null);
  return [...new Set(aliases)];
}

export function publicOrigins(env: Env = process.env): string[] {
  const configured = configuredPublicUrl(env);
  const primary = configured ? originOrNull(configured) : null;
  return [...new Set([...(primary ? [primary] : []), ...publicUrlAliases(env)])];
}

export function extensionOrigin(env: Env = process.env): string {
  const chosen = env.AVEIA_EXTENSION_ORIGIN?.trim() || env.AVEIA_PUBLIC_URL?.trim() || "";
  return chosen ? httpsOrigin(chosen) ?? "" : "";
}

export function aliasForHost(headers: Headers, env: Env): string | null {
  const host = (headers.get("x-forwarded-host") ?? headers.get("host") ?? "").split(",")[0]!.trim().toLowerCase();
  if (!host || !/^[a-z0-9.:-]+$/.test(host)) return null;
  const candidate = originOrNull(`https://${host}`);
  if (!candidate) return null;
  return publicUrlAliases(env).find((alias) => alias === candidate) ?? null;
}

export function publicBaseUrlFromHeaders(headers: Headers, fallback: string, env: Env = process.env): string {
  const configured = configuredPublicUrl(env);
  if (configured) return aliasForHost(headers, env) ?? configured;
  const forwardedHost = headers.get("x-forwarded-host") ?? headers.get("host");
  const forwardedProto = headers.get("x-forwarded-proto") ?? "http";
  if (forwardedHost && /^[a-z0-9.:-]+$/i.test(forwardedHost)) {
    const proto = forwardedProto === "https" ? "https" : "http";
    return `${proto}://${forwardedHost}`;
  }
  return fallback;
}

export function publicBaseUrl(request: Request, env: Env = process.env): string {
  return publicBaseUrlFromHeaders(request.headers, new URL(request.url).origin, env);
}

export function primaryPublicUrl(request: Request, env: Env = process.env): string {
  return configuredPublicUrl(env) ?? publicBaseUrl(request, env);
}

export function primaryPublicUrlFromHeaders(headers: Headers, fallback: string, env: Env = process.env): string {
  return configuredPublicUrl(env) ?? publicBaseUrlFromHeaders(headers, fallback, env);
}
