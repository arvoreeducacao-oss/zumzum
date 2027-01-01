import type { Pool } from "pg";
import { loadAgendaForDay } from "./calendar/agenda";
import type { Fetcher } from "./calendar/google";
import { calendarSettings, type CalendarSettings } from "./calendar/settings";
import { allowedDomains } from "./config";
import type { Db } from "./db";
import { dayBounds } from "./format";
import { isAllowedEmail } from "./identity";
import { announceMeetingSoon, phoneNoticeEndpoint, type SoonMeeting } from "./phone-notices";

type Env = Record<string, string | undefined>;
type Person = { id: string; email: string };
type Kept = { readAt: number; meetings: SoonMeeting[] };

export const SOON_LEAD_MILLISECONDS = 5 * 60 * 1000;
export const AGENDA_KEPT_MILLISECONDS = 5 * 60 * 1000;
export const AGENDAS_PER_ROUND = 10;
const FRESH_MILLISECONDS = 30 * 1000;
const ROUND_MILLISECONDS = 15 * 1000;

export type MeetingSoonOptions = {
  env?: Env;
  settings?: () => CalendarSettings | null;
  fetcher?: Fetcher;
  announce?: typeof announceMeetingSoon;
};

const keyOf = (person: Person, meeting: SoonMeeting) => `${person.id}|${meeting.id}|${meeting.startsAt}`;

export function startsSoon(meeting: Pick<SoonMeeting, "startsAt">, now: number): boolean {
  const left = Date.parse(meeting.startsAt) - now;
  return left > 0 && left <= SOON_LEAD_MILLISECONDS;
}

export function createMeetingSoonRound(options: MeetingSoonOptions = {}): (db: Db, now?: Date) => Promise<void> {
  const env = options.env ?? process.env;
  const settingsOf = options.settings ?? (() => calendarSettings(env));
  const announce = options.announce ?? announceMeetingSoon;
  const agendas = new Map<string, Kept>();
  const told = new Map<string, number>();

  const refresh = async (db: Db, person: Person, settings: CalendarSettings, now: Date): Promise<void> => {
    const later = new Date(now.getTime() + SOON_LEAD_MILLISECONDS);
    const days = dayBounds(now).from.getTime() === dayBounds(later).from.getTime() ? [now] : [now, later];
    const read = await Promise.all(days.map((day) => loadAgendaForDay(db, person.id, settings, day, now, options.fetcher ?? fetch)));
    const states = new Set(read.map(({ state }) => state));
    const kept = states.has("disconnected") || (states.size === 1 && states.has("ready")) ? [] : (agendas.get(person.id)?.meetings ?? []);
    const found = read.flatMap((agenda) => (agenda.state === "ready" ? agenda.items.map(({ id, title, startsAt, endsAt }) => ({ id, title, startsAt, endsAt })) : []));
    const meetings = new Map([...kept, ...found].map((meeting) => [keyOf(person, meeting), meeting]));
    agendas.set(person.id, { readAt: now.getTime(), meetings: [...meetings.values()] });
  };

  const dueOf = (person: Person, now: number): SoonMeeting[] =>
    (agendas.get(person.id)?.meetings ?? []).filter((meeting) => startsSoon(meeting, now) && !told.has(keyOf(person, meeting)));

  const tell = async (db: Db, person: Person, settings: CalendarSettings, now: Date): Promise<void> => {
    if (dueOf(person, now.getTime()).length === 0) return;
    if (now.getTime() - (agendas.get(person.id)?.readAt ?? 0) > FRESH_MILLISECONDS) await refresh(db, person, settings, now);
    for (const meeting of dueOf(person, now.getTime())) {
      if (await announce(person.email, meeting, { env })) told.set(keyOf(person, meeting), Date.parse(meeting.startsAt));
    }
  };

  return async (db, now = new Date()) => {
    const settings = settingsOf();
    if (!settings || !phoneNoticeEndpoint(env)) return;
    const found = await db.query<Person>("SELECT u.id, u.email FROM calendar_connections c JOIN users u ON u.id = c.user_id ORDER BY u.id");
    const people = found.rows.filter((person) => isAllowedEmail(person.email, allowedDomains(env)));
    const known = new Set(people.map((person) => person.id));
    for (const id of agendas.keys()) if (!known.has(id)) agendas.delete(id);
    for (const [key, startsAt] of told) if (startsAt < now.getTime()) told.delete(key);

    const readAt = (person: Person) => agendas.get(person.id)?.readAt ?? 0;
    const stale = people
      .filter((person) => now.getTime() - readAt(person) >= AGENDA_KEPT_MILLISECONDS)
      .sort((a, b) => readAt(a) - readAt(b))
      .slice(0, AGENDAS_PER_ROUND);
    await Promise.all(stale.map((person) => refresh(db, person, settings, now)));
    await Promise.all(people.map((person) => tell(db, person, settings, now)));
  };
}

type GlobalWithSoon = typeof globalThis & { aveiaMeetingSoon?: NodeJS.Timeout };

export function startMeetingSoonNotices(pool: Pool, intervalMs: number = ROUND_MILLISECONDS): void {
  const holder = globalThis as GlobalWithSoon;
  if (holder.aveiaMeetingSoon || !phoneNoticeEndpoint()) return;
  const round = createMeetingSoonRound();
  let running = false;
  holder.aveiaMeetingSoon = setInterval(() => {
    if (running) return;
    running = true;
    round(pool)
      .catch((error) => console.error(`[aveia] meeting soon notices failed with ${error instanceof Error ? error.name : "error"}`))
      .finally(() => {
        running = false;
      });
  }, intervalMs);
  holder.aveiaMeetingSoon.unref();
}
