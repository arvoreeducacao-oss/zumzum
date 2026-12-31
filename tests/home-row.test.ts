import { describe, expect, it } from "vitest";
import { isStillUpcoming } from "@/lib/calendar/agenda-items";
import { participantNames, withoutViewer } from "@/lib/faces";

describe("names under the meeting title", () => {
  it("joins up to three names and counts the rest", () => {
    expect(participantNames([])).toBe("");
    expect(participantNames(["Caio Tavares"])).toBe("Caio Tavares");
    expect(participantNames(["Caio Tavares", "Bruna Reis"])).toBe("Caio Tavares e Bruna Reis");
    expect(participantNames(["Caio Tavares", "Bruna Reis", "Rafa Lima"])).toBe("Caio Tavares, Bruna Reis e Rafa Lima");
    expect(participantNames(["Caio Tavares", "Bruna Reis", "Rafa Lima", "Dani Prado", "Paula Andrade"])).toBe("Caio Tavares, Bruna Reis, Rafa Lima e mais 2");
  });

  it("leaves the viewer out", () => {
    const people = [
      { name: "Lia Moreira", isViewer: true },
      { name: "Caio Tavares", isViewer: false },
    ];
    expect(withoutViewer(people).map((person) => person.name)).toEqual(["Caio Tavares"]);
  });
});

describe("upcoming meetings on the agenda", () => {
  const now = new Date("2026-11-29T15:00:00-03:00");

  it("keeps a meeting until ten minutes after it starts", () => {
    expect(isStillUpcoming({ startsAt: "2026-11-29T15:30:00-03:00" }, now)).toBe(true);
    expect(isStillUpcoming({ startsAt: "2026-11-29T14:51:00-03:00" }, now)).toBe(true);
    expect(isStillUpcoming({ startsAt: "2026-11-29T14:50:00-03:00" }, now)).toBe(false);
    expect(isStillUpcoming({ startsAt: "2026-11-29T13:00:00-03:00" }, now)).toBe(false);
  });
});
