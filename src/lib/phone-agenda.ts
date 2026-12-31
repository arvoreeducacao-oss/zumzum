import type { AgendaItem, JoinKind } from "./calendar/agenda-items";
import { isStillUpcoming } from "./calendar/agenda-items";
import { initialsOf } from "./faces";
import { agendaDayParts, clockTime, dayBounds, dayKey, dayLabel, durationLabel, startsInLabel, weekdayParts } from "./format";
import type { PhonePerson, PhoneRowStatus } from "./phone-row";

export const DAY_PARAM = "day";
export const AGENDA_REACH_DAYS = 14;

const ONE_DAY_MS = 24 * 60 * 60 * 1000;
const FACES_KEPT = 4;
const SHORT_CALL_NAMES: Record<JoinKind, string> = { meet: "Meet", zoom: "Zoom", teams: "Teams" };

export type RecordedEvent = { meetingId: string; status: PhoneRowStatus | null };

export type AgendaEntry = {
  id: string;
  title: string;
  startsAt: string;
  endsAt: string;
  start: string;
  length: string;
  joinUrl: string;
  where: string;
  people: PhonePerson[];
  guests: PhonePerson[] | null;
  recorded: RecordedEvent | null;
};

export type AgendaDay = { key: string; offset: number; weekday: string; number: string; label: string; entries: AgendaEntry[] };
export type AgendaWeek = AgendaDay[];
export type AgendaMoments = { now: AgendaEntry[]; next: AgendaEntry | null; later: AgendaEntry[]; past: AgendaEntry[] };

function dayAt(now: Date, offset: number): Date {
  return new Date(now.getTime() + offset * ONE_DAY_MS);
}

export function agendaOffsets(now: Date): { first: number; last: number } {
  return {
    first: -AGENDA_REACH_DAYS - weekdayParts(dayAt(now, -AGENDA_REACH_DAYS)).index,
    last: AGENDA_REACH_DAYS + 6 - weekdayParts(dayAt(now, AGENDA_REACH_DAYS)).index,
  };
}

export function agendaRange(now: Date): { from: Date; to: Date } {
  const { first, last } = agendaOffsets(now);
  return { from: dayBounds(dayAt(now, first)).from, to: dayBounds(dayAt(now, last)).to };
}

function entryOf(item: AgendaItem, photos: ReadonlyMap<string, string>, recorded: ReadonlyMap<string, RecordedEvent>): AgendaEntry {
  const count = item.others + 1;
  const people = item.attendees.slice(0, FACES_KEPT).map((person) => ({ name: person.name, initials: initialsOf(person.name), photoUrl: photos.get(person.email) ?? null, isViewer: false }));
  return {
    id: item.id,
    title: item.title,
    startsAt: item.startsAt,
    endsAt: item.endsAt,
    start: clockTime(item.startsAt),
    length: durationLabel((Date.parse(item.endsAt) - Date.parse(item.startsAt)) / 1000),
    joinUrl: item.joinUrl,
    where: count > 1 ? `${SHORT_CALL_NAMES[item.joinKind]} · ${count} pessoas` : SHORT_CALL_NAMES[item.joinKind],
    people,
    guests: item.attendees.length > people.length ? null : people,
    recorded: recorded.get(item.id) ?? null,
  };
}

function labelOf(date: Date, offset: number, now: Date): string {
  const label = dayLabel(date.toISOString(), now);
  return offset === 1 ? `Amanhã, ${label.charAt(0).toLowerCase()}${label.slice(1)}` : label;
}

export function agendaWeeks(items: AgendaItem[], now: Date, photos: ReadonlyMap<string, string> = new Map(), recorded: ReadonlyMap<string, RecordedEvent> = new Map()): AgendaWeek[] {
  const { first, last } = agendaOffsets(now);
  const weeks: AgendaWeek[] = [];
  const days = new Map<string, AgendaDay>();
  for (let offset = first; offset <= last; offset += 1) {
    const date = dayAt(now, offset);
    const { key, name, day, index } = weekdayParts(date);
    const entry: AgendaDay = { key, offset, weekday: name.slice(0, 3), number: day, label: labelOf(date, offset, now), entries: [] };
    if (index === 0 || weeks.length === 0) weeks.push([]);
    weeks[weeks.length - 1]?.push(entry);
    days.set(key, entry);
  }
  for (const item of items) days.get(dayKey(item.startsAt))?.entries.push(entryOf(item, photos, recorded));
  return weeks;
}

export function scheduledFor(startsAt: string, endsAt: string, now: Date): { span: string; soon: string | null } {
  const start = new Date(startsAt);
  const { label, day, month } = agendaDayParts(start, now);
  const isFar = label.toLowerCase() === weekdayParts(start).name;
  const countsDown = Date.parse(endsAt) > now.getTime() && (label === "Hoje" || start <= now);
  return {
    span: `${isFar ? `${label} ${day} de ${month}` : label}, ${clockTime(startsAt)} às ${clockTime(endsAt)}`,
    soon: countsDown ? startsInLabel(startsAt, now).toLowerCase() : null,
  };
}

export function agendaMoments(entries: AgendaEntry[], now: Date): AgendaMoments {
  const moments: AgendaMoments = { now: [], next: null, later: [], past: [] };
  for (const entry of entries) {
    if (Date.parse(entry.endsAt) <= now.getTime()) moments.past.push(entry);
    else if (!isStillUpcoming(entry, now)) moments.now.push(entry);
    else if (moments.next === null) moments.next = entry;
    else moments.later.push(entry);
  }
  return moments;
}

export function dayFromOffset(weeks: AgendaWeek[], offset: string | null): AgendaDay | null {
  const wanted = offset !== null && /^-?\d{1,2}$/.test(offset) ? Number(offset) : 0;
  const days = weeks.flat();
  return days.find((day) => day.offset === wanted) ?? days.find((day) => day.offset === 0) ?? null;
}
