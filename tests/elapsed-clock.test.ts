import { describe, expect, it } from "vitest";
import { elapsedClock } from "@/lib/format";

describe("elapsedClock", () => {
  it("shows minutes without a leading zero, as the recording pill does", () => {
    expect(elapsedClock(4)).toBe("0:04");
    expect(elapsedClock(724)).toBe("12:04");
  });

  it("adds the hours once the recording passes one hour", () => {
    expect(elapsedClock(3725)).toBe("1:02:05");
  });
});
