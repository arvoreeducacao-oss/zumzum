import { describe, expect, it } from "vitest";
import { lastSeenLabel, otherBrowsers, phoneSettingsLabel } from "@/lib/phone-settings";

const now = new Date("2026-12-30T15:00:00-03:00");

describe("account list on the phone", () => {
  it("names the two rows that read differently from the computer", () => {
    expect(phoneSettingsLabel("compartilhar")).toBe("Quem vê ao terminar");
    expect(phoneSettingsLabel("celular")).toBe("Gravador do celular");
    expect(phoneSettingsLabel("agenda")).toBe("Agenda");
  });

  it("says when the app was last seen, from the most recent moment", () => {
    expect(lastSeenLabel([null, "2026-12-28T12:00:00Z", "2026-12-30T12:40:00Z"], now)).toBe("Visto hoje, 09:40");
    expect(lastSeenLabel(["2026-12-20T12:40:00Z"], now)).toMatch(/^Visto em 20 de dez/);
  });

  it("says nothing when the app was never seen", () => {
    expect(lastSeenLabel([], now)).toBeNull();
    expect(lastSeenLabel([null], now)).toBeNull();
  });

  it("does not count this phone among the other browsers", () => {
    expect(otherBrowsers(3, true)).toBe(2);
    expect(otherBrowsers(3, false)).toBe(3);
    expect(otherBrowsers(0, true)).toBe(0);
  });
});
