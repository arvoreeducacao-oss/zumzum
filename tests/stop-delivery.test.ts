import { describe, expect, it } from "vitest";
import {
  CALL_AUDIO_RETRY_DELAYS_MS,
  flushUntilEmpty,
  lateSummaryOutcome,
  readLateSummaries,
  sendWithRetry,
  writeLateSummaries,
  type Clock,
} from "@/lib/stop-delivery";

function fakeClock(): Clock & { waited: number[] } {
  let current = 0;
  const waited: number[] = [];
  return {
    waited,
    now: () => current,
    wait: async (ms) => {
      waited.push(ms);
      current += ms;
    },
  };
}

function memoryStore(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  return {
    getItem: (key: string) => values.get(key) ?? null,
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

describe("stop waits for the chunk queue", () => {
  it("keeps flushing until the queue is empty", async () => {
    const counts = [3, 2, 0];
    const clock = fakeClock();
    const remaining = await flushUntilEmpty(async () => counts.shift() ?? 0, { timeoutMs: 120_000, retryMs: 2_000 }, clock);
    expect(remaining).toBe(0);
    expect(clock.waited).toEqual([2_000, 2_000]);
  });

  it("gives up at the deadline and reports what is left", async () => {
    const clock = fakeClock();
    const remaining = await flushUntilEmpty(async () => 4, { timeoutMs: 10_000, retryMs: 2_000 }, clock);
    expect(remaining).toBe(4);
    expect(clock.now()).toBe(10_000);
  });

  it("does not wait at all when the queue is already empty", async () => {
    const clock = fakeClock();
    expect(await flushUntilEmpty(async () => 0, { timeoutMs: 120_000, retryMs: 2_000 }, clock)).toBe(0);
    expect(clock.waited).toEqual([]);
  });
});

describe("the call audio is sent again after a restart", () => {
  it("retries a dropped connection and a gateway error, then stops at the first answer", async () => {
    const answers: Array<() => Promise<Response>> = [
      () => Promise.reject(new TypeError("Failed to fetch")),
      async () => new Response(null, { status: 502 }),
      async () => new Response(JSON.stringify({ replaced: 12 }), { status: 200 }),
    ];
    const clock = fakeClock();
    let calls = 0;
    const response = await sendWithRetry(() => {
      calls += 1;
      return answers.shift()!();
    }, CALL_AUDIO_RETRY_DELAYS_MS, clock);
    expect(response?.status).toBe(200);
    expect(calls).toBe(3);
    expect(clock.waited).toEqual(CALL_AUDIO_RETRY_DELAYS_MS.slice(0, 2));
  });

  it("does not retry a refusal, because sending the same audio again cannot change it", async () => {
    let calls = 0;
    const response = await sendWithRetry(async () => {
      calls += 1;
      return new Response(null, { status: 400 });
    }, CALL_AUDIO_RETRY_DELAYS_MS, fakeClock());
    expect(response?.status).toBe(400);
    expect(calls).toBe(1);
  });

  it("stops after the last delay when the server never comes back", async () => {
    let calls = 0;
    const response = await sendWithRetry(async () => {
      calls += 1;
      return new Response(null, { status: 503 });
    }, [10, 20], fakeClock());
    expect(response?.status).toBe(503);
    expect(calls).toBe(3);
  });
});

describe("a summary made before the late chunks arrived is made again", () => {
  it("waits while the summary is still running or the server is restarting", () => {
    expect(lateSummaryOutcome(202, { ok: true, already: true })).toBe("wait");
    expect(lateSummaryOutcome(503, null)).toBe("wait");
  });

  it("is done once the server accepted or refused the new summary", () => {
    expect(lateSummaryOutcome(202, { ok: true })).toBe("done");
    expect(lateSummaryOutcome(400, { error: "bad-request" })).toBe("done");
    expect(lateSummaryOutcome(404, { error: "not-found" })).toBe("done");
  });

  it("remembers the meetings across page loads, without duplicates", () => {
    const store = memoryStore();
    writeLateSummaries(["m1", "m2", "m1"], store);
    expect(readLateSummaries(store)).toEqual(["m1", "m2"]);
  });

  it("reads a broken or foreign value as an empty list", () => {
    expect(readLateSummaries(memoryStore({ "aveia:late-summaries": "{oops" }))).toEqual([]);
    expect(readLateSummaries(memoryStore({ "aveia:late-summaries": '{"m1":true}' }))).toEqual([]);
    expect(readLateSummaries(memoryStore({ "aveia:late-summaries": '["m1", 7]' }))).toEqual(["m1"]);
    expect(readLateSummaries(null)).toEqual([]);
  });
});
