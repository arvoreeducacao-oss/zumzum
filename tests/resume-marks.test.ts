import { describe, expect, it } from "vitest";
import { resumeMarks } from "@/lib/resume-marks";

const lines = [{ at: "2026-12-21T13:00:05.000Z" }, { at: "2026-12-21T13:20:00.000Z" }, { at: "2026-12-21T17:02:10.000Z" }];

describe("resume marks", () => {
  it("sits before the first line after the resume, or at the end when nobody spoke", () => {
    const marks = resumeMarks(lines, ["2026-12-21T18:00:00.000Z", "2026-12-21T17:02:00.000Z"]);
    expect([...marks.keys()]).toEqual([2, 3]);
    expect(marks.get(2)).toEqual([expect.stringMatching(/^Retomada às \d{2}:\d{2}$/)]);
  });

  it("skips invalid dates and meetings without a resume", () => {
    expect(resumeMarks(lines, ["not a date"]).size).toBe(0);
    expect(resumeMarks(lines).size).toBe(0);
  });
});
