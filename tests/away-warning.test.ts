import { describe, expect, it } from "vitest";
import { asksNotificationPermission, silenceWarningTitle } from "@/lib/away-warning";

describe("silence warning away from the ZumZum tab", () => {
  it("asks for notifications only while the browser has not asked yet", () => {
    expect(asksNotificationPermission("default")).toBe(true);
    expect(asksNotificationPermission("granted")).toBe(false);
    expect(asksNotificationPermission("denied")).toBe(false);
    expect(asksNotificationPermission("unsupported")).toBe(false);
  });

  it("puts the warning at the start of the tab title, where it shows in the tab bar", () => {
    expect(silenceWarningTitle(42, "ZumZum")).toBe("Ainda está aí? Para em 42 s · ZumZum");
  });
});
