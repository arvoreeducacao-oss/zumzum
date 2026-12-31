import { describe, expect, it } from "vitest";
import { CHROME_MANUAL_PACKAGE_PATH, FIREFOX_PACKAGE_PATH, pickInstallOption } from "../src/lib/extension-install";

const FIREFOX = "Mozilla/5.0 (X11; Linux x86_64; rv:140.0) Gecko/20100101 Firefox/140.0";
const CHROME = "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/145.0.0.0 Safari/537.36";
const SAFARI = "Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15";

describe("pickInstallOption", () => {
  it("gives Firefox the signed package hosted by the app", () => {
    expect(pickInstallOption(FIREFOX, undefined)).toEqual({ kind: "firefox", url: FIREFOX_PACKAGE_PATH });
    expect(pickInstallOption(FIREFOX, "https://loja.example/aveia")).toEqual({ kind: "firefox", url: FIREFOX_PACKAGE_PATH });
  });

  it("sends Chrome to the store once a store link is configured", () => {
    expect(pickInstallOption(CHROME, "https://loja.example/aveia")).toEqual({ kind: "chrome-store", url: "https://loja.example/aveia" });
  });

  it("offers Chrome the manual package while there is no store link", () => {
    expect(pickInstallOption(CHROME, undefined)).toEqual({ kind: "chrome-manual", url: CHROME_MANUAL_PACKAGE_PATH });
    expect(pickInstallOption(CHROME, "http://loja.example/aveia")).toEqual({ kind: "chrome-manual", url: CHROME_MANUAL_PACKAGE_PATH });
  });

  it("offers nothing to browsers the extension does not support", () => {
    expect(pickInstallOption(SAFARI, undefined)).toBeNull();
    expect(pickInstallOption(null, "  ")).toBeNull();
  });
});
