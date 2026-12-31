import { CALENDAR_SCOPES, type CalendarSettings } from "./settings";

const AUTH_URL = "https://accounts.google.com/o/oauth2/v2/auth";
const TOKEN_URL = "https://oauth2.googleapis.com/token";
const REVOKE_URL = "https://oauth2.googleapis.com/revoke";
const CALENDARS_URL = "https://www.googleapis.com/calendar/v3/calendars";
const CALENDAR_LIST_URL = "https://www.googleapis.com/calendar/v3/users/me/calendarList";
const CALENDAR_LIST_FIELDS = "items(id,primary,selected,accessRole)";
const READABLE_ROLES = new Set(["reader", "writer", "owner"]);
export const MAX_CALENDARS = 12;
const EVENT_ITEM_FIELDS =
  "id,iCalUID,status,summary,start,end,hangoutLink,location,description,eventType,conferenceData/entryPoints(entryPointType,uri),attendees(self,responseStatus,email,displayName,resource)";
const EVENT_FIELDS = `items(${EVENT_ITEM_FIELDS})`;
const TIMEOUT_MILLISECONDS = 5000;
const MOST_EVENT_PAGES = 6;
const QUOTA_REASONS = new Set(["rateLimitExceeded", "userRateLimitExceeded", "quotaExceeded", "dailyLimitExceeded"]);
const AVATAR_HOST_PATTERN = /^[a-z0-9-]+\.googleusercontent\.com$/;

export type Fetcher = (url: string, init?: RequestInit) => Promise<Response>;

export type GoogleEvent = {
  id?: string;
  iCalUID?: string;
  status?: string;
  summary?: string;
  start?: { dateTime?: string; date?: string };
  end?: { dateTime?: string; date?: string };
  hangoutLink?: string;
  location?: string;
  description?: string;
  eventType?: string;
  conferenceData?: { entryPoints?: { entryPointType?: string; uri?: string }[] };
  attendees?: { self?: boolean; responseStatus?: string; email?: string; displayName?: string; resource?: boolean }[];
};

export type TokenGrant = { accessToken: string; expiresInSeconds: number; refreshToken: string | null; email: string | null; picture: string | null; scopes: string[] };

export class GoogleRefusal extends Error {
  kind: "revoked" | "unavailable";

  constructor(kind: "revoked" | "unavailable", detail: string) {
    super(detail);
    this.name = "GoogleRefusal";
    this.kind = kind;
  }
}

export function consentUrl(settings: CalendarSettings, redirectUri: string, state: string, loginHint: string): string {
  const url = new URL(AUTH_URL);
  url.searchParams.set("client_id", settings.clientId);
  url.searchParams.set("redirect_uri", redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("scope", CALENDAR_SCOPES.join(" "));
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "false");
  url.searchParams.set("login_hint", loginHint);
  url.searchParams.set("state", state);
  return url.toString();
}

type IdClaims = { email?: unknown; email_verified?: unknown; picture?: unknown };

function claimsOfIdToken(idToken: unknown): IdClaims {
  if (typeof idToken !== "string") return {};
  const payload = idToken.split(".")[1];
  if (!payload) return {};
  try {
    const claims: unknown = JSON.parse(Buffer.from(payload, "base64url").toString("utf8"));
    return claims && typeof claims === "object" ? (claims as IdClaims) : {};
  } catch {
    return {};
  }
}

function emailFromClaims(claims: IdClaims): string | null {
  if (claims.email_verified !== true && claims.email_verified !== "true") return null;
  return typeof claims.email === "string" ? claims.email.toLowerCase() : null;
}

export function cleanAvatarUrl(raw: unknown): string | null {
  if (typeof raw !== "string" || raw.length > 2000) return null;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !AVATAR_HOST_PATTERN.test(url.hostname)) return null;
  return `https://${url.hostname}${url.pathname}${url.search}`;
}

async function askToken(settings: CalendarSettings, fields: Record<string, string>, fetcher: Fetcher): Promise<TokenGrant> {
  const body = new URLSearchParams({ client_id: settings.clientId, client_secret: settings.clientSecret, ...fields });
  let response: Response;
  try {
    response = await fetcher(TOKEN_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: body.toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    });
  } catch {
    throw new GoogleRefusal("unavailable", "token-offline");
  }
  let said: Record<string, unknown> = {};
  try {
    said = (await response.json()) as Record<string, unknown>;
  } catch {
    said = {};
  }
  if (!response.ok) {
    const reason = typeof said.error === "string" ? said.error : `http-${response.status}`;
    throw new GoogleRefusal(reason === "invalid_grant" ? "revoked" : "unavailable", reason);
  }
  if (typeof said.access_token !== "string") throw new GoogleRefusal("unavailable", "no-access-token");
  const claims = claimsOfIdToken(said.id_token);
  return {
    accessToken: said.access_token,
    expiresInSeconds: Number(said.expires_in) || 0,
    refreshToken: typeof said.refresh_token === "string" ? said.refresh_token : null,
    email: emailFromClaims(claims),
    picture: cleanAvatarUrl(claims.picture),
    scopes: typeof said.scope === "string" ? said.scope.split(/\s+/).filter(Boolean) : [],
  };
}

export function exchangeCode(settings: CalendarSettings, code: string, redirectUri: string, fetcher: Fetcher = fetch): Promise<TokenGrant> {
  return askToken(settings, { grant_type: "authorization_code", code, redirect_uri: redirectUri }, fetcher);
}

export function refreshAccess(settings: CalendarSettings, refreshToken: string, fetcher: Fetcher = fetch): Promise<TokenGrant> {
  return askToken(settings, { grant_type: "refresh_token", refresh_token: refreshToken }, fetcher);
}

export async function revokeGrant(token: string, fetcher: Fetcher = fetch): Promise<void> {
  try {
    await fetcher(REVOKE_URL, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ token }).toString(),
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    });
  } catch {
    return;
  }
}

export type GoogleCalendar = { id?: string; primary?: boolean; selected?: boolean; accessRole?: string };

export function shownCalendarIds(calendars: GoogleCalendar[]): string[] {
  const others = calendars
    .filter((calendar) => calendar.primary !== true && calendar.selected === true && typeof calendar.id === "string" && READABLE_ROLES.has(calendar.accessRole ?? ""))
    .map((calendar) => calendar.id as string);
  return ["primary", ...new Set(others)].slice(0, MAX_CALENDARS);
}

export async function listShownCalendars(accessToken: string, fetcher: Fetcher = fetch): Promise<string[]> {
  const url = new URL(CALENDAR_LIST_URL);
  url.searchParams.set("minAccessRole", "reader");
  url.searchParams.set("fields", CALENDAR_LIST_FIELDS);
  let response: Response;
  try {
    response = await fetcher(url.toString(), {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    });
  } catch {
    throw new GoogleRefusal("unavailable", "calendar-list-offline");
  }
  if (!response.ok) throw new GoogleRefusal("unavailable", `calendar-list-${response.status}`);
  const said = (await response.json().catch(() => ({}))) as { items?: unknown };
  return shownCalendarIds(Array.isArray(said.items) ? (said.items as GoogleCalendar[]) : []);
}

async function isOverQuota(response: Response): Promise<boolean> {
  const said = (await response.json().catch(() => null)) as { error?: { errors?: { reason?: string }[] } } | null;
  return (said?.error?.errors ?? []).some((one) => QUOTA_REASONS.has(one.reason ?? ""));
}

type EventsPage = { events: GoogleEvent[]; next: string };

async function readEventsPage(accessToken: string, from: Date, to: Date, fetcher: Fetcher, calendarId: string, page: Record<string, string>): Promise<EventsPage> {
  const url = new URL(`${CALENDARS_URL}/${encodeURIComponent(calendarId)}/events`);
  url.searchParams.set("timeMin", from.toISOString());
  url.searchParams.set("timeMax", to.toISOString());
  url.searchParams.set("singleEvents", "true");
  url.searchParams.set("orderBy", "startTime");
  for (const [name, value] of Object.entries(page)) url.searchParams.set(name, value);
  let response: Response;
  try {
    response = await fetcher(url.toString(), {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    });
  } catch {
    throw new GoogleRefusal("unavailable", "events-offline");
  }
  if (response.status === 403 && (await isOverQuota(response))) throw new GoogleRefusal("unavailable", "events-quota");
  if (response.status === 401 || response.status === 403) throw new GoogleRefusal("revoked", `events-${response.status}`);
  if (!response.ok) throw new GoogleRefusal("unavailable", `events-${response.status}`);
  const said = (await response.json().catch(() => ({}))) as { items?: unknown; nextPageToken?: unknown };
  return { events: Array.isArray(said.items) ? (said.items as GoogleEvent[]) : [], next: typeof said.nextPageToken === "string" ? said.nextPageToken : "" };
}

export async function listEventsBetween(accessToken: string, from: Date, to: Date, fetcher: Fetcher = fetch, calendarId = "primary"): Promise<GoogleEvent[]> {
  return (await readEventsPage(accessToken, from, to, fetcher, calendarId, { maxResults: "50", fields: EVENT_FIELDS })).events;
}

export async function listEveryEventBetween(accessToken: string, from: Date, to: Date, fetcher: Fetcher = fetch): Promise<GoogleEvent[]> {
  const events: GoogleEvent[] = [];
  let next = "";
  for (let page = 0; page < MOST_EVENT_PAGES; page += 1) {
    const read = await readEventsPage(accessToken, from, to, fetcher, "primary", { maxResults: "250", fields: `nextPageToken,${EVENT_FIELDS}`, ...(next ? { pageToken: next } : {}) });
    events.push(...read.events);
    next = read.next;
    if (!next) break;
  }
  return events;
}

export async function getEvent(accessToken: string, eventId: string, fetcher: Fetcher = fetch, calendarId = "primary"): Promise<GoogleEvent | null> {
  const url = new URL(`${CALENDARS_URL}/${encodeURIComponent(calendarId)}/events/${encodeURIComponent(eventId)}`);
  url.searchParams.set("fields", EVENT_ITEM_FIELDS);
  let response: Response;
  try {
    response = await fetcher(url.toString(), {
      headers: { authorization: `Bearer ${accessToken}` },
      cache: "no-store",
      signal: AbortSignal.timeout(TIMEOUT_MILLISECONDS),
    });
  } catch {
    throw new GoogleRefusal("unavailable", "event-offline");
  }
  if (response.status === 404 || response.status === 410) return null;
  if (response.status === 401 || response.status === 403) throw new GoogleRefusal("revoked", `event-${response.status}`);
  if (!response.ok) throw new GoogleRefusal("unavailable", `event-${response.status}`);
  const said = (await response.json().catch(() => null)) as GoogleEvent | null;
  return said && typeof said === "object" ? said : null;
}
