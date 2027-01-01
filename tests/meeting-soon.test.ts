import { randomBytes } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { TodayAgenda } from "@/lib/calendar/agenda";
import type { Db } from "@/lib/db";
import { AGENDAS_PER_ROUND, createMeetingSoonRound, startsSoon } from "@/lib/meeting-soon";

const loadAgendaForDay = vi.hoisted(() => vi.fn());
vi.mock("@/lib/calendar/agenda", () => ({ loadAgendaForDay }));

const env = { AVEIA_PHONE_NOTICE_URL: "https://notices.example.com/signed/v1/notices", AVEIA_PUBLIC_URL: "https://zumzum.example.com", ALLOWED_DOMAINS: "exemplo.com" };
const settings = () => ({ clientId: "client-id", clientSecret: "client-secret", sealKey: randomBytes(32) });
const START = "2026-12-23T17:30:00.000Z";
const END = "2026-12-23T18:30:00.000Z";
const at = (minutes: number) => new Date(Date.parse(START) - minutes * 60_000);

function connected(...people: { id: string; email: string }[]) {
  const query = vi.fn(async () => ({ rows: people, rowCount: people.length }));
  return { db: { query } as unknown as Db, query };
}

const lia = { id: "u1", email: "lia@exemplo.com" };

const ready = (...items: { id: string; startsAt: string }[]) => ({ state: "ready", googleEmail: lia.email, items: items.map((item) => ({ title: "Planejamento", endsAt: END, ...item })) }) as unknown as TodayAgenda;

describe("a meeting about to start", () => {
  const announce = vi.fn(async () => true);
  const round = (more: { env?: Record<string, string | undefined> } = {}) => createMeetingSoonRound({ env, settings, announce, ...more });

  beforeEach(() => {
    announce.mockReset();
    announce.mockResolvedValue(true);
    loadAgendaForDay.mockReset();
    loadAgendaForDay.mockResolvedValue(ready({ id: "e1", startsAt: START }));
  });

  it("counts only the five minutes before the start", () => {
    const meeting = { id: "e1", startsAt: START };
    expect(startsSoon(meeting, at(5.1).getTime())).toBe(false);
    expect(startsSoon(meeting, at(5).getTime())).toBe(true);
    expect(startsSoon(meeting, at(0).getTime())).toBe(false);
  });

  it("tells the person once, five minutes before", async () => {
    const { db } = connected(lia);
    const run = round();
    await run(db, at(9));
    expect(announce).not.toHaveBeenCalled();
    await run(db, at(4.9));
    await run(db, at(4.6));
    await run(db, at(1));
    expect(announce.mock.calls).toEqual([["lia@exemplo.com", { id: "e1", title: "Planejamento", startsAt: START, endsAt: END }, { env }]]);
  });

  it("reads the agenda again before telling, so a cancelled or moved meeting stays quiet", async () => {
    const { db } = connected(lia);
    const run = round();
    await run(db, at(9));
    loadAgendaForDay.mockResolvedValue(ready({ id: "e1", startsAt: new Date(Date.parse(START) + 3_600_000).toISOString() }));
    await run(db, at(4.9));
    expect(announce).not.toHaveBeenCalled();
  });

  it("keeps the last agenda when Google does not answer", async () => {
    const { db } = connected(lia);
    const run = round();
    await run(db, at(9));
    loadAgendaForDay.mockResolvedValue({ state: "failed", googleEmail: lia.email });
    await run(db, at(4.9));
    expect(announce).toHaveBeenCalledTimes(1);
  });

  it("tries again on the next round when the notice was not delivered", async () => {
    const { db } = connected(lia);
    const run = round();
    announce.mockResolvedValueOnce(false);
    await run(db, at(4.9));
    await run(db, at(4.6));
    await run(db, at(4.3));
    expect(announce).toHaveBeenCalledTimes(2);
  });

  it("sees the meetings on both sides of midnight", async () => {
    const { db } = connected(lia);
    const today = { id: "late", title: "Retrospectiva", startsAt: "2026-12-24T02:59:00.000Z", endsAt: "2026-12-24T03:30:00.000Z" };
    const tomorrow = { id: "early", title: "Planejamento", startsAt: "2026-12-24T03:01:00.000Z", endsAt: "2026-12-24T03:30:00.000Z" };
    loadAgendaForDay.mockImplementation(async (_db, _user, _settings, day: Date) => ready(day.getTime() < Date.parse("2026-12-24T03:00:00.000Z") ? today : tomorrow));
    await round()(db, new Date("2026-12-24T02:57:00.000Z"));
    expect(announce.mock.calls.map((call) => (call as unknown[])[1])).toEqual([today, tomorrow]);
  });

  it("keeps the side of midnight that Google answered when the other one fails", async () => {
    const { db } = connected(lia);
    const tomorrow = { id: "early", title: "Planejamento", startsAt: "2026-12-24T03:01:00.000Z", endsAt: "2026-12-24T03:30:00.000Z" };
    loadAgendaForDay.mockResolvedValueOnce({ state: "failed", googleEmail: lia.email }).mockResolvedValueOnce(ready(tomorrow));
    await round()(db, new Date("2026-12-24T02:57:00.000Z"));
    expect(announce.mock.calls.map((call) => (call as unknown[])[1])).toEqual([tomorrow]);
  });

  it("reads each agenda every five minutes and a few of them at a time", async () => {
    const people = Array.from({ length: AGENDAS_PER_ROUND + 3 }, (_, index) => ({ id: `u${index}`, email: `p${index}@exemplo.com` }));
    const { db } = connected(...people);
    loadAgendaForDay.mockResolvedValue(ready());
    const run = round();
    await run(db, at(60));
    expect(loadAgendaForDay).toHaveBeenCalledTimes(AGENDAS_PER_ROUND);
    await run(db, at(59.7));
    expect(loadAgendaForDay).toHaveBeenCalledTimes(people.length);
    await run(db, at(58));
    expect(loadAgendaForDay).toHaveBeenCalledTimes(people.length);
    await run(db, at(54.9));
    expect(loadAgendaForDay).toHaveBeenCalledTimes(people.length + AGENDAS_PER_ROUND);
  });

  it("ignores an address outside the company", async () => {
    await round()(connected({ id: "u2", email: "lia@outro.com" }).db, at(4));
    expect(loadAgendaForDay).not.toHaveBeenCalled();
    expect(announce).not.toHaveBeenCalled();
  });

  it("does nothing without the notice service", async () => {
    const { db, query } = connected(lia);
    await round({ env: { ...env, AVEIA_PHONE_NOTICE_URL: undefined } })(db, at(4));
    expect(query).not.toHaveBeenCalled();
  });
});
