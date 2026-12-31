import { beforeEach, describe, expect, it, vi } from "vitest";
import { publishedInactivity, publishInactivity, resetPublishedInactivity, resolveInactivity, subscribeInactivity } from "@/lib/live-capture-preferences";

describe("live capture preferences", () => {
  beforeEach(() => resetPublishedInactivity());

  it("keeps the value the page loaded with until a new one is saved", () => {
    expect(resolveInactivity({ stopMinutes: 15, warningSeconds: 60 }, publishedInactivity())).toEqual({ stopMinutes: 15, warningSeconds: 60 });
  });

  it("uses the saved value at once, without reloading the page", () => {
    publishInactivity({ stopMinutes: 60, warningSeconds: 60 });
    expect(resolveInactivity({ stopMinutes: 15, warningSeconds: 60 }, publishedInactivity())).toEqual({ stopMinutes: 60, warningSeconds: 60 });
  });

  it("tells the recorder when the value changes, and only then", () => {
    const listener = vi.fn();
    const stop = subscribeInactivity(listener);
    publishInactivity({ stopMinutes: 60, warningSeconds: 60 });
    publishInactivity({ stopMinutes: 60, warningSeconds: 60 });
    publishInactivity({ stopMinutes: 0, warningSeconds: 60 });
    stop();
    publishInactivity({ stopMinutes: 30, warningSeconds: 60 });
    expect(listener).toHaveBeenCalledTimes(2);
  });
});
