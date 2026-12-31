import { parseSealKey } from "./seal";

export type CalendarSettings = { clientId: string; clientSecret: string; sealKey: Buffer };

type Env = Record<string, string | undefined>;

export const CALENDAR_EVENTS_SCOPE = "https://www.googleapis.com/auth/calendar.events.readonly";
export const CALENDAR_LIST_SCOPE = "https://www.googleapis.com/auth/calendar.calendarlist.readonly";
export const DIRECTORY_SCOPE = "https://www.googleapis.com/auth/directory.readonly";
export const CALENDAR_SCOPES = ["openid", "email", "profile", CALENDAR_EVENTS_SCOPE, CALENDAR_LIST_SCOPE, DIRECTORY_SCOPE];
export const CALENDAR_CALLBACK_PATH = "/api/calendar/callback";

export function calendarSettings(env: Env = process.env): CalendarSettings | null {
  const clientId = env.GOOGLE_CLIENT_ID?.trim();
  const clientSecret = env.GOOGLE_CLIENT_SECRET?.trim();
  const sealKey = parseSealKey(env.AVEIA_TOKEN_KEY);
  if (!clientId || !clientSecret || !sealKey) return null;
  return { clientId, clientSecret, sealKey };
}
