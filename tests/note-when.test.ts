import { describe, expect, it } from "vitest";
import { whenChip, whenLabel } from "@/lib/format";

const NOW = new Date("2026-11-29T15:00:00-03:00");

describe("when a note happened", () => {
  it("says today and yesterday by name", () => {
    expect(whenLabel("2026-11-29T14:00:00-03:00", NOW)).toBe("Hoje, 14:00");
    expect(whenLabel("2026-11-28T09:30:00-03:00", NOW)).toBe("Ontem, 09:30");
  });

  it("names the day and month of an older meeting", () => {
    expect(whenLabel("2026-11-27T14:00:00-03:00", NOW)).toBe("27 de novembro, 14:00");
  });

  it("adds the year when the meeting is from another year", () => {
    expect(whenLabel("2025-03-04T10:00:00-03:00", NOW)).toBe("4 de março de 2025, 10:00");
  });

  it("uses the São Paulo clock", () => {
    expect(whenLabel("2026-11-27T02:30:00Z", NOW)).toBe("26 de novembro, 23:30");
  });

  it("keeps the duration on the chip", () => {
    expect(whenChip("2026-11-27T14:00:00-03:00", 0, NOW)).toBe("27 de novembro, 14:00");
    expect(whenChip("2026-11-27T14:00:00-03:00", 1800, NOW)).toMatch(/^27 de novembro, 14:00 · /);
  });
});
