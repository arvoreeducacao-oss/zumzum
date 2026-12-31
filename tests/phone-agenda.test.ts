import { describe, expect, it } from "vitest";
import type { AgendaItem } from "@/lib/calendar/agenda-items";
import { listEveryEventBetween, type Fetcher } from "@/lib/calendar/google";
import { agendaMoments, agendaOffsets, agendaRange, agendaWeeks, dayFromOffset, scheduledFor } from "@/lib/phone-agenda";

const NOW = new Date("2027-01-12T13:18:00Z");

function item(id: string, startsAt: string, minutes: number, others = 2): AgendaItem {
  return {
    id,
    title: `Reunião ${id}`,
    startsAt,
    endsAt: new Date(Date.parse(startsAt) + minutes * 60_000).toISOString(),
    joinUrl: "https://meet.google.com/abc-defg-hij",
    joinKind: "meet",
    others,
    attendees: [{ name: "Bruna Reis", email: "bruna.reis@exemplo.com" }],
    moment: "later",
  };
}

describe("the week of the agenda on the phone", () => {
  it("shows whole weeks, Monday to Sunday, around 14 days to each side", () => {
    const weeks = agendaWeeks([], NOW);
    expect(weeks).toHaveLength(5);
    expect(weeks.every((days) => days.length === 7)).toBe(true);
    expect(weeks.map((days) => days.map((day) => day.weekday).join(" "))).toEqual(Array(5).fill("seg ter qua qui sex sáb dom"));
    expect(agendaOffsets(NOW)).toEqual({ first: -15, last: 19 });
    const { from, to } = agendaRange(NOW);
    expect(from.toISOString()).toBe("2026-12-28T03:00:00.000Z");
    expect(to.toISOString()).toBe("2027-02-01T03:00:00.000Z");
  });

  it("puts each meeting on its own day, in Brasilia time", () => {
    const weeks = agendaWeeks([item("noite", "2027-01-13T02:30:00Z", 30), item("dia", "2027-01-13T14:00:00Z", 60)], NOW);
    expect(dayFromOffset(weeks, null)?.entries.map((entry) => entry.id)).toEqual(["noite"]);
    const tomorrow = dayFromOffset(weeks, "1");
    expect(tomorrow?.label).toBe("Amanhã, quarta 13 de janeiro");
    expect(tomorrow?.entries.map(({ id, start, length, where }) => ({ id, start, length, where }))).toEqual([{ id: "dia", start: "11:00", length: "1 h", where: "Meet · 3 pessoas" }]);
  });

  it("opens on today when the address asks for a day that does not exist", () => {
    const weeks = agendaWeeks([], NOW);
    expect(dayFromOffset(weeks, "99")?.offset).toBe(0);
    expect(dayFromOffset(weeks, "abc")?.offset).toBe(0);
    expect(dayFromOffset(weeks, "-3")?.offset).toBe(-3);
  });

  it("splits what is on now, the next one, the rest of the day and what is over", () => {
    const items = [item("foi", "2027-01-12T12:00:00Z", 38), item("agora", "2027-01-12T13:00:00Z", 60), item("proxima", "2027-01-12T13:30:00Z", 45), item("tarde", "2027-01-12T17:00:00Z", 60)];
    const entries = dayFromOffset(agendaWeeks(items, NOW), null)?.entries ?? [];
    const moments = agendaMoments(entries, NOW);
    expect(moments.past.map((entry) => entry.id)).toEqual(["foi"]);
    expect(moments.now.map((entry) => entry.id)).toEqual(["agora"]);
    expect(moments.next?.id).toBe("proxima");
    expect(moments.later.map((entry) => entry.id)).toEqual(["tarde"]);
  });

  it("says what happened to the recorded meeting", () => {
    const recorded = new Map([["foi", { meetingId: "m1", status: { kind: "waiting" as const, tone: "warn" as const, text: "Esperando o computador" } }]]);
    const entries = dayFromOffset(agendaWeeks([item("foi", "2027-01-12T12:00:00Z", 38)], NOW, new Map([["bruna.reis@exemplo.com", "https://exemplo.com/foto"]]), recorded), null)?.entries;
    expect(entries?.[0]?.recorded).toEqual({ meetingId: "m1", status: { kind: "waiting", tone: "warn", text: "Esperando o computador" } });
    expect(entries?.[0]?.people).toEqual([{ name: "Bruna Reis", initials: "BR", photoUrl: "https://exemplo.com/foto", isViewer: false }]);
  });
});

describe("reading a whole stretch of the calendar", () => {
  it("follows the Google pages to the end", async () => {
    const asked: (string | null)[] = [];
    const fetcher: Fetcher = async (url) => {
      const page = new URL(url).searchParams.get("pageToken");
      asked.push(page);
      const body = page === null ? { items: [{ id: "a" }], nextPageToken: "p2" } : { items: [{ id: "b" }] };
      return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
    };
    const events = await listEveryEventBetween("token", new Date("2027-01-01T00:00:00Z"), new Date("2027-02-01T00:00:00Z"), fetcher);
    expect(events.map((event) => event.id)).toEqual(["a", "b"]);
    expect(asked).toEqual([null, "p2"]);
  });
});

describe("the line that says when a scheduled meeting is", () => {
  const at = (startsAt: string, endsAt: string) => scheduledFor(startsAt, endsAt, NOW);

  it("counts down only on the day of the meeting", () => {
    expect(at("2027-01-12T13:30:00Z", "2027-01-12T14:15:00Z")).toEqual({ span: "Hoje, 10:30 às 11:15", soon: "em 12 min" });
    expect(at("2027-01-12T18:30:00Z", "2027-01-12T19:00:00Z")).toEqual({ span: "Hoje, 15:30 às 16:00", soon: "em 5 h" });
    expect(at("2027-01-13T19:15:00Z", "2027-01-13T20:00:00Z")).toEqual({ span: "Amanhã, 16:15 às 17:00", soon: null });
    expect(at("2027-01-15T12:00:00Z", "2027-01-15T13:00:00Z")).toEqual({ span: "Sexta 15 de janeiro, 09:00 às 10:00", soon: null });
  });

  it("says a meeting is happening until it ends, and nothing after that", () => {
    expect(at("2027-01-12T13:00:00Z", "2027-01-12T14:00:00Z").soon).toBe("agora");
    expect(at("2027-01-12T12:00:00Z", "2027-01-12T13:00:00Z")).toEqual({ span: "Hoje, 09:00 às 10:00", soon: null });
  });
});

describe("the guests a tapped meeting already knows", () => {
  it("hands them over only when the list is whole", () => {
    const crowd = { ...item("cheia", "2027-01-12T14:00:00Z", 30, 5), attendees: ["Ana", "Bruna", "Caio", "Dani", "Edu"].map((name) => ({ name, email: `${name.toLowerCase()}@exemplo.com` })) };
    const [small, full] = dayFromOffset(agendaWeeks([item("pequena", "2027-01-12T13:30:00Z", 30, 1), crowd], NOW), null)?.entries ?? [];
    expect(small?.guests?.map((person) => person.name)).toEqual(["Bruna Reis"]);
    expect(full?.people).toHaveLength(4);
    expect(full?.guests).toBeNull();
  });
});
