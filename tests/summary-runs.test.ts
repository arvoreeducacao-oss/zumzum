import { describe, expect, it } from "vitest";
import { isSummaryRunningHere, trackSummaryRun } from "@/lib/summary-runs";

const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe("a running summary renews its lease", () => {
  it("beats while the run lasts and stops when it ends", async () => {
    let beats = 0;
    await trackSummaryRun("m-beats", () => pause(75), { beat: async () => void (beats += 1), everyMs: 20, forMs: 10_000 });
    const atEnd = beats;
    await pause(60);

    expect(atEnd).toBeGreaterThanOrEqual(2);
    expect(beats).toBe(atEnd);
    expect(isSummaryRunningHere("m-beats")).toBe(false);
  });

  it("stops beating after its time limit, so a hung run can still be failed by the sweep", async () => {
    let beats = 0;
    await trackSummaryRun("m-hung", () => pause(120), { beat: async () => void (beats += 1), everyMs: 20, forMs: 50 });

    expect(beats).toBeLessThanOrEqual(2);
  });

  it("keeps one heartbeat and stays running while a nested run of the same meeting goes on", async () => {
    let beats = 0;
    let runningInside = false;
    await trackSummaryRun(
      "m-nested",
      async () => {
        await trackSummaryRun("m-nested", () => pause(70), { beat: async () => void (beats += 100), everyMs: 20 });
        runningInside = isSummaryRunningHere("m-nested");
      },
      { beat: async () => void (beats += 1), everyMs: 20, forMs: 10_000 },
    );

    expect(runningInside).toBe(true);
    expect(beats).toBeGreaterThan(0);
    expect(beats).toBeLessThan(100);
    expect(isSummaryRunningHere("m-nested")).toBe(false);
  });
});
