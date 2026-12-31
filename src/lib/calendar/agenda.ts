import type { Db } from "../db";
import { dayBounds } from "../format";
import { toAgendaItems, toDayItems, type AgendaItem, type CalendarSource, type DayItem } from "./agenda-items";
import { dropConnection, readConnection } from "./connections";
import { getEvent, GoogleRefusal, listEventsBetween, listEveryEventBetween, listShownCalendars, refreshAccess, type Fetcher } from "./google";
import { unseal } from "./seal";
import { CALENDAR_LIST_SCOPE, type CalendarSettings } from "./settings";
import { syncDirectoryIfStale } from "../directory";
import { setAvatar } from "../users";

export type TodayAgenda =
  | { state: "unavailable" }
  | { state: "disconnected" }
  | { state: "failed"; googleEmail: string }
  | { state: "ready"; googleEmail: string; items: AgendaItem[] };

export type AgendaEvent =
  | { state: "unavailable" }
  | { state: "disconnected" }
  | { state: "failed"; googleEmail: string }
  | { state: "ready"; googleEmail: string; item: AgendaItem | null };

export type FullDay =
  | { state: "unavailable" }
  | { state: "disconnected" }
  | { state: "failed"; googleEmail: string }
  | { state: "ready"; googleEmail: string; items: DayItem[]; allCalendars: boolean };

type HeldAccess = { token: string; expiresAt: number; scopes: string[] };
type GlobalWithAccess = typeof globalThis & { aveiaCalendarAccess?: Map<string, HeldAccess> };

const EXPIRY_MARGIN_MILLISECONDS = 60 * 1000;

function heldAccess(): Map<string, HeldAccess> {
  const holder = globalThis as GlobalWithAccess;
  if (!holder.aveiaCalendarAccess) holder.aveiaCalendarAccess = new Map();
  return holder.aveiaCalendarAccess;
}

export function forgetAccess(userId: string): void {
  heldAccess().delete(userId);
}

type Reading<T> =
  | { state: "unavailable" }
  | { state: "disconnected" }
  | { state: "failed"; googleEmail: string }
  | { state: "ready"; googleEmail: string; value: T };

async function readCalendar<T>(
  db: Db,
  userId: string,
  settings: CalendarSettings | null,
  now: Date,
  fetcher: Fetcher,
  read: (access: HeldAccess) => Promise<T>,
): Promise<Reading<T>> {
  if (!settings) return { state: "unavailable" };
  const connection = await readConnection(db, userId);
  if (!connection) return { state: "disconnected" };
  const refreshToken = unseal(connection.refreshTokenSealed, settings.sealKey);
  if (!refreshToken) {
    await dropConnection(db, userId);
    return { state: "disconnected" };
  }
  try {
    let access = heldAccess().get(userId);
    if (!access || access.expiresAt - EXPIRY_MARGIN_MILLISECONDS <= now.getTime()) {
      const grant = await refreshAccess(settings, refreshToken, fetcher);
      access = { token: grant.accessToken, expiresAt: now.getTime() + grant.expiresInSeconds * 1000, scopes: grant.scopes };
      heldAccess().set(userId, access);
      if (grant.picture) await setAvatar(db, userId, grant.picture);
    }
    void syncDirectoryIfStale(db, access, now, fetcher);
    return { state: "ready", googleEmail: connection.googleEmail, value: await read(access) };
  } catch (error) {
    forgetAccess(userId);
    if (error instanceof GoogleRefusal && error.kind === "revoked") {
      await dropConnection(db, userId);
      return { state: "disconnected" };
    }
    if (!(error instanceof GoogleRefusal)) console.error("[aveia] agenda do Google falhou", error);
    return { state: "failed", googleEmail: connection.googleEmail };
  }
}

export const AGENDA_DAY_RANGE = 14;

export function agendaDayOffset(value: string): number {
  if (!/^-?\d{1,3}$/.test(value)) return 0;
  return Math.max(-AGENDA_DAY_RANGE, Math.min(AGENDA_DAY_RANGE, Number(value)));
}

export function agendaDay(now: Date, offset: number): Date {
  return new Date(now.getTime() + offset * 24 * 60 * 60 * 1000);
}

export async function loadAgendaForDay(
  db: Db,
  userId: string,
  settings: CalendarSettings | null,
  day: Date,
  now: Date = new Date(),
  fetcher: Fetcher = fetch,
): Promise<TodayAgenda> {
  const reading = await readCalendar(db, userId, settings, now, fetcher, async (access) => {
    const { from, to } = dayBounds(day);
    return toAgendaItems(await listEventsBetween(access.token, from, to, fetcher), now);
  });
  if (reading.state !== "ready") return reading;
  return { state: "ready", googleEmail: reading.googleEmail, items: reading.value };
}

export async function loadAgendaBetween(
  db: Db,
  userId: string,
  settings: CalendarSettings | null,
  range: { from: Date; to: Date },
  now: Date = new Date(),
  fetcher: Fetcher = fetch,
): Promise<TodayAgenda> {
  const reading = await readCalendar(db, userId, settings, now, fetcher, async (access) => toAgendaItems(await listEveryEventBetween(access.token, range.from, range.to, fetcher), now));
  if (reading.state !== "ready") return reading;
  return { state: "ready", googleEmail: reading.googleEmail, items: reading.value };
}

export async function loadAgendaEvent(
  db: Db,
  userId: string,
  settings: CalendarSettings | null,
  eventId: string,
  now: Date = new Date(),
  fetcher: Fetcher = fetch,
): Promise<AgendaEvent> {
  const reading = await readCalendar(db, userId, settings, now, fetcher, async (access) => {
    const event = await getEvent(access.token, eventId, fetcher);
    return event ? (toAgendaItems([event], now)[0] ?? null) : null;
  });
  if (reading.state !== "ready") return reading;
  return { state: "ready", googleEmail: reading.googleEmail, item: reading.value };
}

export function loadTodayAgenda(
  db: Db,
  userId: string,
  settings: CalendarSettings | null,
  now: Date = new Date(),
  fetcher: Fetcher = fetch,
): Promise<TodayAgenda> {
  return loadAgendaForDay(db, userId, settings, now, now, fetcher);
}

export async function loadFullDay(
  db: Db,
  userId: string,
  settings: CalendarSettings | null,
  now: Date = new Date(),
  fetcher: Fetcher = fetch,
): Promise<FullDay> {
  const reading = await readCalendar(db, userId, settings, now, fetcher, async (access) => {
    const { from, to } = dayBounds(now);
    const allCalendars = access.scopes.includes(CALENDAR_LIST_SCOPE);
    const ids = allCalendars ? await listShownCalendars(access.token, fetcher).catch(() => ["primary"]) : ["primary"];
    const calendars = await Promise.all(
      ids.map(async (id) => {
        const source: CalendarSource = id === "primary" ? "primary" : "other";
        const events = source === "primary" ? await listEventsBetween(access.token, from, to, fetcher) : await listEventsBetween(access.token, from, to, fetcher, id).catch(() => []);
        return { source, events };
      }),
    );
    return { items: toDayItems(calendars, now), allCalendars };
  });
  if (reading.state !== "ready") return reading;
  return { state: "ready", googleEmail: reading.googleEmail, ...reading.value };
}
