import type { GoogleEvent } from "./google";

export type JoinKind = "meet" | "zoom" | "teams";
export type AgendaMoment = "past" | "now" | "soon" | "later";

export type AgendaItem = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  joinUrl: string;
  joinKind: JoinKind;
  others: number;
  attendees: AgendaAttendee[];
  moment: AgendaMoment;
};

export type AgendaAttendee = { name: string; email: string };

export const AGENDA_LATE_JOIN_MILLISECONDS = 10 * 60 * 1000;

export function isStillUpcoming(item: Pick<AgendaItem, "startsAt">, now: Date): boolean {
  return Date.parse(item.startsAt) + AGENDA_LATE_JOIN_MILLISECONDS > now.getTime();
}

const MAX_ATTENDEES = 30;
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

function nameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? "";
  return local
    .split(/[._-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

export function attendeesOf(event: GoogleEvent): AgendaAttendee[] {
  const people: AgendaAttendee[] = [];
  for (const attendee of event.attendees ?? []) {
    if (attendee.self === true || attendee.resource === true) continue;
    const email = typeof attendee.email === "string" ? attendee.email.trim().toLowerCase() : "";
    if (!EMAIL_PATTERN.test(email) || email.endsWith("resource.calendar.google.com")) continue;
    const display = typeof attendee.displayName === "string" ? attendee.displayName.trim().slice(0, 120) : "";
    people.push({ name: display || nameFromEmail(email), email });
    if (people.length >= MAX_ATTENDEES) break;
  }
  return people;
}

const SOON_MILLISECONDS = 10 * 60 * 1000;
const HIDDEN_EVENT_TYPES = new Set(["workingLocation", "outOfOffice", "focusTime", "birthday"]);
const URL_PATTERN = /https:\/\/[^\s<>"')\]]+/g;

export function joinKindOf(rawUrl: string): JoinKind | null {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || url.username || url.password) return null;
  const host = url.hostname.toLowerCase();
  if (host === "meet.google.com") return "meet";
  if (host === "zoom.us" || host.endsWith(".zoom.us")) return "zoom";
  if (host === "teams.microsoft.com" || host === "teams.live.com") return "teams";
  return null;
}

export function joinLinkOf(event: GoogleEvent): { url: string; kind: JoinKind } | null {
  const candidates: string[] = [];
  if (typeof event.hangoutLink === "string") candidates.push(event.hangoutLink);
  for (const entry of event.conferenceData?.entryPoints ?? []) {
    if (entry.entryPointType === "video" && typeof entry.uri === "string") candidates.push(entry.uri);
  }
  for (const text of [event.location, event.description]) {
    if (typeof text === "string") candidates.push(...(text.slice(0, 8000).match(URL_PATTERN) ?? []));
  }
  for (const candidate of candidates) {
    const kind = joinKindOf(candidate);
    if (kind) return { url: new URL(candidate).toString(), kind };
  }
  return null;
}

function momentOf(start: number, end: number, now: number): AgendaMoment {
  if (end <= now) return "past";
  if (start <= now) return "now";
  if (start - now <= SOON_MILLISECONDS) return "soon";
  return "later";
}

type TimedEvent = { id: string; title: string; start: number; end: number; others: number };

function timedEvent(event: GoogleEvent): TimedEvent | null {
  if (event.status === "cancelled") return null;
  if (event.eventType && HIDDEN_EVENT_TYPES.has(event.eventType)) return null;
  const startsAt = event.start?.dateTime;
  const endsAt = event.end?.dateTime;
  if (!startsAt || !endsAt || !event.id) return null;
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  if (!Number.isFinite(start) || !Number.isFinite(end)) return null;
  const attendees = event.attendees ?? [];
  if (attendees.some((attendee) => attendee.self === true && attendee.responseStatus === "declined")) return null;
  return {
    id: event.id,
    title: (event.summary ?? "").trim().slice(0, 200) || "Sem título",
    start,
    end,
    others: attendees.filter((attendee) => attendee.self !== true).length,
  };
}

export function toAgendaItems(events: GoogleEvent[], now: Date): AgendaItem[] {
  const items: AgendaItem[] = [];
  for (const event of events) {
    const timed = timedEvent(event);
    if (!timed) continue;
    const join = joinLinkOf(event);
    if (!join) continue;
    items.push({
      id: timed.id,
      title: timed.title,
      startsAt: new Date(timed.start).toISOString(),
      endsAt: new Date(timed.end).toISOString(),
      joinUrl: join.url,
      joinKind: join.kind,
      others: timed.others,
      attendees: attendeesOf(event),
      moment: momentOf(timed.start, timed.end, now.getTime()),
    });
  }
  return items.sort((left, right) => left.startsAt.localeCompare(right.startsAt));
}

export type CalendarSource = "primary" | "other";

export type DayItem = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  joinUrl: string;
  joinKind: JoinKind | "";
  others: number;
  moment: AgendaMoment;
  remind: boolean;
};

export function toDayItems(calendars: { source: CalendarSource; events: GoogleEvent[] }[], now: Date): DayItem[] {
  const seen = new Set<string>();
  const items: DayItem[] = [];
  for (const { source, events } of calendars) {
    for (const event of events) {
      const timed = timedEvent(event);
      if (!timed) continue;
      const key = `${event.iCalUID || timed.id}|${timed.start}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const join = joinLinkOf(event);
      items.push({
        id: timed.id,
        title: timed.title,
        startsAt: new Date(timed.start).toISOString(),
        endsAt: new Date(timed.end).toISOString(),
        joinUrl: join?.url ?? "",
        joinKind: join?.kind ?? "",
        others: timed.others,
        moment: momentOf(timed.start, timed.end, now.getTime()),
        remind: source === "primary" && join !== null,
      });
    }
  }
  return items.sort((left, right) => left.startsAt.localeCompare(right.startsAt));
}
