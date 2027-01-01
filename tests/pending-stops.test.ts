import { describe, expect, it, vi } from "vitest";
import { readPendingStops, rememberStop, settlePendingStops } from "@/lib/pending-stops";

const HOUR_MS = 60 * 60 * 1000;

function memoryStore(first?: string) {
  let kept = first ?? null;
  return {
    getItem: () => kept,
    setItem: (_key: string, value: string) => {
      kept = value;
    },
  };
}

describe("rememberStop", () => {
  it("keeps one stop for each meeting, with the last time", () => {
    const store = memoryStore();
    rememberStop({ meetingId: "one", at: 1 }, store);
    rememberStop({ meetingId: "two", at: 2 }, store);
    rememberStop({ meetingId: "one", at: 3 }, store);
    expect(readPendingStops(store)).toEqual([
      { meetingId: "two", at: 2 },
      { meetingId: "one", at: 3 },
    ]);
  });

  it("reads nothing from a broken or missing store", () => {
    expect(readPendingStops(memoryStore("{"))).toEqual([]);
    expect(readPendingStops(memoryStore('[{"meetingId":4},null]'))).toEqual([]);
    expect(readPendingStops(null)).toEqual([]);
  });
});

describe("settlePendingStops", () => {
  it("closes the meeting on the server only after the last part left the phone", async () => {
    const store = memoryStore();
    rememberStop({ meetingId: "one", at: 0 }, store);
    const stop = vi.fn(async () => 200);
    let parts = 2;
    const tools = { now: 1, waitingParts: async () => parts, stop };

    expect(await settlePendingStops(tools, store)).toEqual([]);
    expect(stop).not.toHaveBeenCalled();
    expect(readPendingStops(store)).toHaveLength(1);

    parts = 0;
    expect(await settlePendingStops(tools, store)).toEqual(["one"]);
    expect(stop).toHaveBeenCalledExactlyOnceWith({ meetingId: "one", at: 0 });
    expect(readPendingStops(store)).toEqual([]);
  });

  it.each([null, 401, 408, 429, 500, 503])("keeps the stop when the server answers %s", async (status) => {
    const store = memoryStore();
    rememberStop({ meetingId: "one", at: 0 }, store);
    expect(await settlePendingStops({ now: 1, waitingParts: async () => 0, stop: async () => status }, store)).toEqual([]);
    expect(readPendingStops(store)).toHaveLength(1);
  });

  it.each([200, 404, 409])("lets go when the server answers %s", async (status) => {
    const store = memoryStore();
    rememberStop({ meetingId: "one", at: 0 }, store);
    expect(await settlePendingStops({ now: 1, waitingParts: async () => 0, stop: async () => status }, store)).toEqual(["one"]);
  });

  it("lets go without a call after the time in which the server closes by itself", async () => {
    const store = memoryStore();
    rememberStop({ meetingId: "one", at: 0 }, store);
    const stop = vi.fn(async () => 200);
    expect(await settlePendingStops({ now: 6 * HOUR_MS, waitingParts: async () => 3, stop }, store)).toEqual(["one"]);
    expect(stop).not.toHaveBeenCalled();
  });

  it("keeps a stop that arrives while another one is being sent", async () => {
    const store = memoryStore();
    rememberStop({ meetingId: "one", at: 0 }, store);
    const stop = async () => {
      rememberStop({ meetingId: "two", at: 1 }, store);
      return 200;
    };
    expect(await settlePendingStops({ now: 1, waitingParts: async () => 0, stop }, store)).toEqual(["one"]);
    expect(readPendingStops(store)).toEqual([{ meetingId: "two", at: 1 }]);
  });
});
