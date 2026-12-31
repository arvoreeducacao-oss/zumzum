import { describe, expect, it } from "vitest";
import { isHappening, messageParts } from "@/lib/live-recording";

const meeting = { id: "one", title: "Reunião inventada", startsAt: "2026-12-30T14:00:00.000Z", endsAt: "2026-12-30T14:30:00.000Z" };
const at = (time: string) => Date.parse(`2026-12-30T${time}:00.000Z`);

describe("isHappening", () => {
  it("goes from ten minutes before the start to the end", () => {
    expect(isHappening(meeting, at("13:49"))).toBe(false);
    expect(isHappening(meeting, at("13:50"))).toBe(true);
    expect(isHappening(meeting, at("14:29"))).toBe(true);
    expect(isHappening(meeting, at("14:30"))).toBe(false);
  });
});

describe("messageParts", () => {
  it("takes the first sentence as the title", () => {
    expect(messageParts("O microfone parou. Toque em Tentar de novo.")).toEqual({ title: "O microfone parou", detail: "Toque em Tentar de novo." });
    expect(messageParts("O microfone parou.")).toEqual({ title: "O microfone parou", detail: null });
  });
});
