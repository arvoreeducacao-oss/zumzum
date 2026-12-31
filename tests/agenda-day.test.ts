import { describe, expect, it } from "vitest";
import { agendaDay, agendaDayOffset, AGENDA_DAY_RANGE } from "@/lib/calendar/agenda";
import { agendaDayParts, meetingStartLabel, startsInLabel } from "@/lib/format";

const NOW = new Date("2026-11-03T17:52:00Z");

describe("agendaDayOffset", () => {
  it("reads a whole number of days and keeps it inside the range", () => {
    expect(agendaDayOffset("")).toBe(0);
    expect(agendaDayOffset("2")).toBe(2);
    expect(agendaDayOffset("-1")).toBe(-1);
    expect(agendaDayOffset("400")).toBe(AGENDA_DAY_RANGE);
    expect(agendaDayOffset("-400")).toBe(-AGENDA_DAY_RANGE);
    expect(agendaDayOffset("1.5")).toBe(0);
    expect(agendaDayOffset("amanha")).toBe(0);
  });
});

describe("agendaDayParts", () => {
  it("names today, tomorrow and yesterday, and the weekday for other days", () => {
    expect(agendaDayParts(NOW, NOW)).toEqual({ day: "3", month: "novembro", label: "Hoje" });
    expect(agendaDayParts(agendaDay(NOW, 1), NOW)).toEqual({ day: "4", month: "novembro", label: "Amanhã" });
    expect(agendaDayParts(agendaDay(NOW, -1), NOW)).toEqual({ day: "2", month: "novembro", label: "Ontem" });
    expect(agendaDayParts(agendaDay(NOW, 2), NOW)).toEqual({ day: "5", month: "novembro", label: "Quinta" });
  });
});

describe("startsInLabel", () => {
  it("counts minutes, then hours, and says now once the meeting started", () => {
    expect(startsInLabel("2026-11-03T18:00:00Z", NOW)).toBe("Em 8 min");
    expect(startsInLabel("2026-11-03T17:52:30Z", NOW)).toBe("Em 1 min");
    expect(startsInLabel("2026-11-03T19:51:00Z", NOW)).toBe("Em 1 h");
    expect(startsInLabel("2026-11-03T17:50:00Z", NOW)).toBe("Agora");
  });
});

describe("meetingStartLabel", () => {
  it("gives the start time with how long is left today, and the day when it is not today", () => {
    expect(meetingStartLabel("2026-11-03T18:00:00Z", NOW)).toEqual({ lead: "Começa às 15:00", detail: "em 8 min" });
    expect(meetingStartLabel("2026-11-03T20:00:00Z", NOW)).toEqual({ lead: "Começa às 17:00", detail: "em 2 h" });
    expect(meetingStartLabel("2026-11-04T13:00:00Z", NOW)).toEqual({ lead: "Começa amanhã às 10:00", detail: null });
    expect(meetingStartLabel("2026-11-06T13:00:00Z", NOW)).toEqual({ lead: "Começa em 6 de novembro, às 10:00", detail: null });
    expect(meetingStartLabel("2026-11-03T17:30:00Z", NOW)).toEqual({ lead: "Começou às 14:30", detail: null });
  });
});
