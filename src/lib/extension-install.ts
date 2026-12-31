export const FIREFOX_PACKAGE_PATH = "/extensao/aveia-firefox.xpi";
export const FIREFOX_UPDATES_PATH = "/extensao/firefox-updates.json";
export const CHROME_MANUAL_PACKAGE_PATH = "/extensao/aveia-chrome.zip";

export type InstallOption =
  | { kind: "firefox"; url: string }
  | { kind: "chrome-store"; url: string }
  | { kind: "chrome-manual"; url: string };

function isFirefox(userAgent: string): boolean {
  return /\bFirefox\//.test(userAgent) && !/\bSeamonkey\//i.test(userAgent);
}

function isChromeFamily(userAgent: string): boolean {
  return /\b(Chrome|Chromium)\//.test(userAgent) && !isFirefox(userAgent);
}

export function pickInstallOption(userAgent: string | null, configuredStoreUrl: string | undefined): InstallOption | null {
  const agent = userAgent ?? "";
  if (isFirefox(agent)) return { kind: "firefox", url: FIREFOX_PACKAGE_PATH };
  const storeUrl = configuredStoreUrl?.trim() ?? "";
  if (/^https:\/\//.test(storeUrl)) return { kind: "chrome-store", url: storeUrl };
  if (isChromeFamily(agent)) return { kind: "chrome-manual", url: CHROME_MANUAL_PACKAGE_PATH };
  return null;
}
