import { describe, expect, it } from "vitest";
import { compareVersions, desktopVersion, minimumRecordingVersion, parseVersion, requireRecordingVersion } from "@/lib/app-version";

function appRequest(userAgent?: string): Request {
  return new Request("http://aveia.test/api/app/captions", { method: "POST", headers: userAgent ? { "user-agent": userAgent } : {} });
}

function statusOf(action: () => void): number | null {
  try {
    action();
    return null;
  } catch (error) {
    return (error as { status?: number }).status ?? -1;
  }
}

describe("the desktop app version gate", () => {
  it("reads the version the app puts in its user agent", () => {
    expect(desktopVersion("aveia-desktop/0.4.49")).toEqual({ major: 0, minor: 4, patch: 49, prerelease: false });
    expect(desktopVersion("aveia-desktop/1.2.3-beta.1")).toEqual({ major: 1, minor: 2, patch: 3, prerelease: true });
    expect(desktopVersion("Mozilla/5.0 aveia-desktop/0.5.0")).toMatchObject({ minor: 5 });
    expect(desktopVersion("Mozilla/5.0")).toBeNull();
    expect(desktopVersion("aveia-desktop/latest")).toBeNull();
    expect(desktopVersion("not-aveia-desktop/9.9.9")).toBeNull();
    expect(desktopVersion(null)).toBeNull();
  });

  it("orders versions number by number and puts a prerelease before its release", () => {
    const order = ["0.4.9", "0.4.10", "0.5.0-beta.1", "0.5.0", "1.0.0"].map((raw) => parseVersion(raw)!);
    for (let index = 1; index < order.length; index += 1) {
      expect(compareVersions(order[index - 1]!, order[index]!)).toBeLessThan(0);
      expect(compareVersions(order[index]!, order[index - 1]!)).toBeGreaterThan(0);
    }
    expect(compareVersions(parseVersion("0.5.0")!, parseVersion("0.5.0")!)).toBe(0);
  });

  it("does nothing while no minimum is set", () => {
    expect(minimumRecordingVersion({})).toBeNull();
    expect(minimumRecordingVersion({ AVEIA_MIN_RECORDING_VERSION: "  " })).toBeNull();
    expect(statusOf(() => requireRecordingVersion(appRequest(), {}))).toBeNull();
  });

  it("refuses a broken minimum instead of letting every app through", () => {
    expect(() => minimumRecordingVersion({ AVEIA_MIN_RECORDING_VERSION: "0.5" })).toThrow();
    expect(() => minimumRecordingVersion({ AVEIA_MIN_RECORDING_VERSION: "0.5.0-beta.2" })).toThrow();
  });

  it("asks old, unknown and prerelease apps to update once a minimum is set", () => {
    const env = { AVEIA_MIN_RECORDING_VERSION: "0.5.0" };
    expect(statusOf(() => requireRecordingVersion(appRequest("aveia-desktop/0.4.49"), env))).toBe(426);
    expect(statusOf(() => requireRecordingVersion(appRequest("aveia-desktop/0.5.0-beta.2"), env))).toBe(426);
    expect(statusOf(() => requireRecordingVersion(appRequest("aveia-desktop/quebrado"), env))).toBe(426);
    expect(statusOf(() => requireRecordingVersion(appRequest("aveia-desktop/0.5.0"), env))).toBeNull();
    expect(statusOf(() => requireRecordingVersion(appRequest("aveia-desktop/0.10.0"), env))).toBeNull();
  });

  it("leaves the site, the phone and the iPhone shortcut out of the desktop minimum", () => {
    const env = { AVEIA_MIN_RECORDING_VERSION: "0.5.0" };
    expect(statusOf(() => requireRecordingVersion(appRequest(), env))).toBeNull();
    expect(statusOf(() => requireRecordingVersion(appRequest("Mozilla/5.0 (iPhone; CPU iPhone OS 18_2 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148"), env))).toBeNull();
    expect(statusOf(() => requireRecordingVersion(appRequest("Mozilla/5.0 (Linux; Android 15) Chrome/143.0 Mobile Safari/537.36"), env))).toBeNull();
    expect(statusOf(() => requireRecordingVersion(appRequest("Shortcuts/3104 CFNetwork/3826 Darwin/24.2.0"), env))).toBeNull();
  });
});
