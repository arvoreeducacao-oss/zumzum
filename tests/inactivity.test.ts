import { describe, expect, it } from "vitest";
import { inactivityState, secondsUntilStop } from "@/lib/inactivity";

const minute = 60_000;

describe("parada por inatividade", () => {
  it("zero minutos desliga", () => {
    expect(inactivityState({ lastSoundAt: 0, now: 999 * minute, stopMinutes: 0, warningSeconds: 60 })).toBe("off");
  });

  it("avisa um minuto antes e para no tempo", () => {
    const base = { lastSoundAt: 0, stopMinutes: 15, warningSeconds: 60 };
    expect(inactivityState({ ...base, now: 13 * minute })).toBe("listening");
    expect(inactivityState({ ...base, now: 14 * minute })).toBe("warning");
    expect(inactivityState({ ...base, now: 15 * minute - 1 })).toBe("warning");
    expect(inactivityState({ ...base, now: 15 * minute })).toBe("stop");
  });

  it("som novo zera a contagem", () => {
    expect(inactivityState({ lastSoundAt: 14 * minute, now: 15 * minute, stopMinutes: 15, warningSeconds: 60 })).toBe("listening");
  });

  it("conta os segundos que faltam", () => {
    expect(secondsUntilStop({ lastSoundAt: 0, now: 14 * minute + 30_500, stopMinutes: 15 })).toBe(30);
    expect(secondsUntilStop({ lastSoundAt: 0, now: 20 * minute, stopMinutes: 15 })).toBe(0);
  });
});
