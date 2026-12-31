import path from "node:path";

export const CHROME_PACKAGE_FILE = "aveia-chrome.zip";
export const FIREFOX_PACKAGE_FILE = "aveia-firefox.xpi";
export const PRIVACY_PAGE_FILE = "privacy.html";

type Env = Record<string, string | undefined>;

export function dataDirectory(env: Env = process.env): string {
  return env.DATA_DIR?.trim() || path.join(process.cwd(), "data");
}

export function packageDirectory(env: Env = process.env): string {
  return path.join(dataDirectory(env), "extension");
}

export function chromePackagePath(env: Env = process.env): string {
  return path.join(packageDirectory(env), CHROME_PACKAGE_FILE);
}

export function firefoxPackagePath(env: Env = process.env): string {
  return path.join(packageDirectory(env), FIREFOX_PACKAGE_FILE);
}

function extensionAddress(env: Env): string | undefined {
  return env.AVEIA_EXTENSION_ORIGIN?.trim() || env.AVEIA_PUBLIC_URL?.trim();
}

export function defaultAddonId(env: Env = process.env): string {
  const configured = extensionAddress(env);
  if (!configured) return "";
  try {
    const parsed = new URL(configured);
    return parsed.protocol === "https:" ? `aveia@${parsed.hostname}` : "";
  } catch {
    return "";
  }
}

export function firefoxAddonId(env: Env = process.env): string {
  return env.AMO_ADDON_ID?.trim() || defaultAddonId(env);
}

export function publicOrigin(env: Env = process.env): string {
  const configured = extensionAddress(env);
  if (!configured) return "";
  try {
    const parsed = new URL(configured);
    return parsed.protocol === "https:" ? parsed.origin : "";
  } catch {
    return "";
  }
}

export function packageMissingResponse(): Response {
  return new Response("O pacote da extensão ainda não foi gerado. Defina AVEIA_EXTENSION_ORIGIN ou AVEIA_PUBLIC_URL com um endereço https e reinicie o app, ou rode npm run pack.", {
    status: 404,
    headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" },
  });
}
