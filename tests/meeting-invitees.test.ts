import { describe, expect, it } from "vitest";
import type { AgendaItem } from "@/lib/calendar/agenda-items";
import { eventAt } from "@/lib/meeting-invitees";

function event(id: string, startsAt: string, endsAt: string, attendees = [{ name: "Caio Tavares", email: "caio.tavares@exemplo.com" }]): AgendaItem {
  return { id, title: id, startsAt, endsAt, joinUrl: "https://meet.google.com/abc-defg-hij", joinKind: "meet", others: attendees.length, attendees, moment: "past" };
}

describe("the calendar event a recording belongs to", () => {
  const planning = event("planning", "2026-12-01T19:00:00.000Z", "2026-12-01T20:00:00.000Z");
  const standup = event("standup", "2026-12-01T19:30:00.000Z", "2026-12-01T19:45:00.000Z");
  const focus = event("focus", "2026-12-01T19:00:00.000Z", "2026-12-01T21:00:00.000Z", []);

  it("picks the event running when the recording started", () => {
    expect(eventAt([planning, focus], new Date("2026-12-01T19:01:09.000Z"))?.id).toBe("planning");
  });

  it("accepts a recording that starts a few minutes before the event", () => {
    expect(eventAt([planning], new Date("2026-12-01T18:50:00.000Z"))?.id).toBe("planning");
  });

  it("prefers the event that starts closest to the recording when two overlap", () => {
    expect(eventAt([planning, standup], new Date("2026-12-01T19:29:00.000Z"))?.id).toBe("standup");
  });

  it("finds nothing outside every event or in an event without invitees", () => {
    expect(eventAt([planning], new Date("2026-12-01T20:05:00.000Z"))).toBeNull();
    expect(eventAt([focus], new Date("2026-12-01T19:10:00.000Z"))).toBeNull();
  });
});
