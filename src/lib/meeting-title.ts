const CALL_APP_LABELS = [
  "computador",
  "Meet",
  "Google Meet",
  "Zoom",
  "Microsoft Teams",
  "Teams",
  "Slack",
  "Discord",
  "WhatsApp",
  "FaceTime",
  "Webex",
  "Google Chrome",
  "Microsoft Edge",
  "Firefox",
  "Brave",
  "Arc",
  "Safari",
  "Zen",
  "Vivaldi",
  "Helium",
  "Opera",
  "Microfone",
];

export const GENERIC_MEETING_TITLES: readonly string[] = ["", "Reunião", "Nova gravação", "Sem título", ...CALL_APP_LABELS.map((label) => `Reunião no ${label}`)];

const GENERIC_TITLES = new Set(GENERIC_MEETING_TITLES.map((title) => title.toLowerCase()));

export const MAX_SUGGESTED_TITLE_CHARS = 80;

export function isGenericMeetingTitle(title: string): boolean {
  return GENERIC_TITLES.has(title.replace(/\s+/g, " ").trim().toLowerCase());
}

export function cleanSuggestedTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const cleaned = value
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^["'“”‘’«»]+|["'“”‘’«»]+$/g, "")
    .replace(/[.;:,]+$/, "")
    .trim();
  if (!cleaned || cleaned.length > MAX_SUGGESTED_TITLE_CHARS) return null;
  if (isGenericMeetingTitle(cleaned)) return null;
  return cleaned;
}
