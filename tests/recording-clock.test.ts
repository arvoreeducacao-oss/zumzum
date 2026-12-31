import { describe, expect, it } from "vitest";
import { clockFrom, pauseClock, recordedMsAt, resumeClock } from "@/lib/recording-clock";

describe("recording clock", () => {
  it("counts only the time in which it records", () => {
    const paused = pauseClock(clockFrom(1_000), 5_000);
    expect(recordedMsAt(paused, 60_000)).toBe(4_000);
    const resumed = resumeClock(paused, 60_000);
    expect(recordedMsAt(resumed, 61_500)).toBe(5_500);
    expect(resumed.startedAt).toBe(1_000);
  });

  it("does not count a second pause or a second resume twice", () => {
    const paused = pauseClock(pauseClock(clockFrom(0), 3_000), 9_000);
    expect(recordedMsAt(paused, 9_000)).toBe(3_000);
    const resumed = resumeClock(resumeClock(paused, 10_000), 12_000);
    expect(recordedMsAt(resumed, 13_000)).toBe(6_000);
  });

  it("never goes back when the clock of the phone does", () => {
    expect(recordedMsAt(clockFrom(5_000), 4_000)).toBe(0);
  });
});
