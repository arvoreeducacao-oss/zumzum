import type { Pool } from "pg";
import { badRequest } from "./errors";

export type CapturePreferences = {
  meetingDetectionNotify: boolean;
  mutedApps: string[];
  autoStart: boolean;
  inactivityStopMinutes: number;
  inactivityWarningSeconds: number;
  consentMessage: string;
  consentAutoPostMeet: boolean;
  agendaReminder: boolean;
  recurringSameTeam: boolean;
};

export type CapturePreferencesPatch = Partial<Omit<CapturePreferences, "inactivityWarningSeconds">>;

export const CAPTURE_LIMITS = {
  mutedApps: 50,
  inactivityStopMaxMinutes: 120,
  inactivityWarningSeconds: 60,
  consentMessageChars: 500,
} as const;

export const DEFAULT_CONSENT_MESSAGE = "Oi! Estou usando o ZumZum para transcrever e tomar notas desta reunião.";

export const DEFAULT_CAPTURE_PREFERENCES: CapturePreferences = {
  meetingDetectionNotify: true,
  mutedApps: [],
  autoStart: false,
  inactivityStopMinutes: 15,
  inactivityWarningSeconds: CAPTURE_LIMITS.inactivityWarningSeconds,
  consentMessage: DEFAULT_CONSENT_MESSAGE,
  consentAutoPostMeet: false,
  agendaReminder: true,
  recurringSameTeam: false,
};

export const KNOWN_APPS: { id: string; name: string }[] = [
  { id: "zoom", name: "Zoom" },
  { id: "teams", name: "Microsoft Teams" },
  { id: "slack", name: "Slack" },
  { id: "discord", name: "Discord" },
  { id: "whatsapp", name: "WhatsApp" },
  { id: "facetime", name: "FaceTime" },
  { id: "webex", name: "Webex" },
  { id: "chrome", name: "Chrome" },
  { id: "firefox", name: "Firefox" },
  { id: "safari", name: "Safari" },
  { id: "edge", name: "Edge" },
  { id: "brave", name: "Brave" },
  { id: "arc", name: "Arc" },
  { id: "zen", name: "Zen" },
  { id: "vivaldi", name: "Vivaldi" },
  { id: "helium", name: "Helium" },
  { id: "opera", name: "Opera" },
  { id: "microphone", name: "Microfone (macOS 13)" },
];

const APP_ID_PATTERN = /^[a-z0-9][a-z0-9._-]{0,99}$/;

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function normalizeConsentMessage(value: string): string {
  return value.replace(/\s+/g, " ").trim();
}

function validMinutes(value: unknown): value is number {
  return typeof value === "number" && Number.isInteger(value) && value >= 0 && value <= CAPTURE_LIMITS.inactivityStopMaxMinutes;
}

function cleanAppIds(value: unknown[]): string[] {
  const ids = value.filter((item): item is string => typeof item === "string").map((item) => item.trim().toLowerCase());
  return [...new Set(ids.filter((id) => APP_ID_PATTERN.test(id)))].slice(0, CAPTURE_LIMITS.mutedApps);
}

export function parseCapturePreferences(raw: unknown): CapturePreferences {
  const stored = asRecord(asRecord(raw).capture);
  const consent = typeof stored.consentMessage === "string" ? normalizeConsentMessage(stored.consentMessage).slice(0, CAPTURE_LIMITS.consentMessageChars) : "";
  return {
    meetingDetectionNotify: typeof stored.meetingDetectionNotify === "boolean" ? stored.meetingDetectionNotify : DEFAULT_CAPTURE_PREFERENCES.meetingDetectionNotify,
    mutedApps: Array.isArray(stored.mutedApps) ? cleanAppIds(stored.mutedApps) : [],
    autoStart: typeof stored.autoStart === "boolean" ? stored.autoStart : DEFAULT_CAPTURE_PREFERENCES.autoStart,
    inactivityStopMinutes: validMinutes(stored.inactivityStopMinutes) ? stored.inactivityStopMinutes : DEFAULT_CAPTURE_PREFERENCES.inactivityStopMinutes,
    inactivityWarningSeconds: CAPTURE_LIMITS.inactivityWarningSeconds,
    consentMessage: consent || DEFAULT_CONSENT_MESSAGE,
    consentAutoPostMeet: typeof stored.consentAutoPostMeet === "boolean" ? stored.consentAutoPostMeet : DEFAULT_CAPTURE_PREFERENCES.consentAutoPostMeet,
    agendaReminder: typeof stored.agendaReminder === "boolean" ? stored.agendaReminder : DEFAULT_CAPTURE_PREFERENCES.agendaReminder,
    recurringSameTeam: typeof stored.recurringSameTeam === "boolean" ? stored.recurringSameTeam : DEFAULT_CAPTURE_PREFERENCES.recurringSameTeam,
  };
}

function requireBoolean(body: Record<string, unknown>, key: keyof CapturePreferencesPatch, patch: CapturePreferencesPatch): void {
  if (!(key in body)) return;
  if (typeof body[key] !== "boolean") throw badRequest(`O campo ${key} precisa ser verdadeiro ou falso.`);
  (patch as Record<string, unknown>)[key] = body[key];
}

export function parseCapturePatch(body: Record<string, unknown>): CapturePreferencesPatch {
  const patch: CapturePreferencesPatch = {};
  requireBoolean(body, "meetingDetectionNotify", patch);
  requireBoolean(body, "autoStart", patch);
  requireBoolean(body, "consentAutoPostMeet", patch);
  requireBoolean(body, "agendaReminder", patch);
  requireBoolean(body, "recurringSameTeam", patch);
  if ("inactivityStopMinutes" in body) {
    if (!validMinutes(body.inactivityStopMinutes)) {
      throw badRequest(`Os minutos sem som precisam ser um número inteiro de 0 a ${CAPTURE_LIMITS.inactivityStopMaxMinutes}.`);
    }
    patch.inactivityStopMinutes = body.inactivityStopMinutes;
  }
  if ("mutedApps" in body) {
    const value = body.mutedApps;
    if (!Array.isArray(value) || value.length > CAPTURE_LIMITS.mutedApps || value.some((item) => typeof item !== "string" || !APP_ID_PATTERN.test(item.trim().toLowerCase()))) {
      throw badRequest(`A lista de apps silenciados aceita até ${CAPTURE_LIMITS.mutedApps} nomes curtos, em minúsculas.`);
    }
    patch.mutedApps = cleanAppIds(value);
  }
  if ("consentMessage" in body) {
    if (typeof body.consentMessage !== "string") throw badRequest("O aviso de consentimento precisa ser um texto.");
    const message = normalizeConsentMessage(body.consentMessage);
    if (message.length > CAPTURE_LIMITS.consentMessageChars) {
      throw badRequest(`O aviso de consentimento aceita até ${CAPTURE_LIMITS.consentMessageChars} caracteres.`);
    }
    patch.consentMessage = message || DEFAULT_CONSENT_MESSAGE;
  }
  return patch;
}

export async function loadCapturePreferences(pool: Pool, userId: string): Promise<CapturePreferences> {
  const result = await pool.query<{ preferences: unknown }>("SELECT preferences FROM users WHERE id = $1", [userId]);
  return parseCapturePreferences(result.rows[0]?.preferences);
}

export async function saveCapturePreferences(pool: Pool, userId: string, patch: CapturePreferencesPatch): Promise<CapturePreferences> {
  const result = await pool.query<{ preferences: unknown }>(
    `UPDATE users
        SET preferences = jsonb_set(preferences, '{capture}', COALESCE(preferences->'capture', '{}'::jsonb) || $2::jsonb)
      WHERE id = $1
      RETURNING preferences`,
    [userId, JSON.stringify(patch)],
  );
  return parseCapturePreferences(result.rows[0]?.preferences);
}
