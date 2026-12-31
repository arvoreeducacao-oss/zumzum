import { createHash, createHmac, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { FIREFOX_PACKAGE_PATH } from "./extension-install";
import { dataDirectory, firefoxAddonId, firefoxPackagePath } from "./extension-packages";

export type StoreVersion = { version: string; file?: { status?: string; url?: string } | null };
export type FirefoxPackage = { bytes: Buffer; version: string | null; source: "store" | "bundled" };
export type FirefoxUpdate = { version: string; update_link: string; update_hash: string };
export type FirefoxUpdateManifest = { addons: Record<string, { updates: FirefoxUpdate[] }> };

const STORE_API = "https://addons.mozilla.org/api/v5/addons/addon";
const CHECK_INTERVAL_MILLISECONDS = 10 * 60 * 1000;
const MAX_PACKAGE_BYTES = 20 * 1024 * 1024;

let lastCheckAt = 0;
let cached: FirefoxPackage | null = null;

function base64Url(input: Buffer | string): string {
  return Buffer.from(input).toString("base64url");
}

export function signStoreToken(issuer: string, secret: string, nowSeconds: number, tokenId: string): string {
  const header = base64Url(JSON.stringify({ alg: "HS256", typ: "JWT" }));
  const payload = base64Url(JSON.stringify({ iss: issuer, jti: tokenId, iat: nowSeconds, exp: nowSeconds + 60 }));
  const signature = createHmac("sha256", secret).update(`${header}.${payload}`).digest("base64url");
  return `${header}.${payload}.${signature}`;
}

export function compareVersions(left: string, right: string): number {
  const leftParts = left.split(".").map((part) => Number.parseInt(part, 10) || 0);
  const rightParts = right.split(".").map((part) => Number.parseInt(part, 10) || 0);
  for (let index = 0; index < Math.max(leftParts.length, rightParts.length); index += 1) {
    const difference = (leftParts[index] ?? 0) - (rightParts[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return 0;
}

export function pickLatestApproved(versions: StoreVersion[]): { version: string; url: string } | null {
  const approved = versions.filter(
    (entry) => entry.file?.status === "public" && typeof entry.file.url === "string" && entry.file.url.startsWith("https://addons.mozilla.org/"),
  );
  approved.sort((left, right) => compareVersions(right.version, left.version));
  const latest = approved[0];
  return latest ? { version: latest.version, url: latest.file!.url! } : null;
}

async function readBundled(): Promise<FirefoxPackage | null> {
  try {
    return { bytes: await readFile(firefoxPackagePath()), version: null, source: "bundled" };
  } catch {
    return null;
  }
}

async function fetchFromStore(issuer: string, secret: string, addonId: string, dataDirectory: string): Promise<FirefoxPackage | null> {
  const authorization = () => `JWT ${signStoreToken(issuer, secret, Math.floor(Date.now() / 1000), randomUUID())}`;
  const listing = await fetch(`${STORE_API}/${encodeURIComponent(addonId)}/versions/?filter=all_with_unlisted&page_size=50`, {
    headers: { authorization: authorization() },
    signal: AbortSignal.timeout(15000),
  });
  if (!listing.ok) return null;
  const body = (await listing.json()) as { results?: StoreVersion[] };
  const latest = pickLatestApproved(body.results ?? []);
  if (!latest) return null;
  if (cached?.source === "store" && cached.version === latest.version) return cached;

  const safeName = latest.version.replace(/[^0-9A-Za-z.-]/g, "_");
  const cacheDirectory = path.join(dataDirectory, "firefox-package");
  const cachePath = path.join(cacheDirectory, `${safeName}.xpi`);
  try {
    return { bytes: await readFile(/* turbopackIgnore: true */ cachePath), version: latest.version, source: "store" };
  } catch {}

  const download = await fetch(latest.url, { headers: { authorization: authorization() }, signal: AbortSignal.timeout(30000) });
  if (!download.ok) return null;
  const bytes = Buffer.from(await download.arrayBuffer());
  if (bytes.length === 0 || bytes.length > MAX_PACKAGE_BYTES || bytes.subarray(0, 2).toString("latin1") !== "PK") return null;
  await mkdir(cacheDirectory, { recursive: true });
  await writeFile(cachePath, bytes);
  return { bytes, version: latest.version, source: "store" };
}

export async function currentFirefoxPackage(): Promise<FirefoxPackage | null> {
  const issuer = process.env.AMO_JWT_ISSUER?.trim();
  const secret = process.env.AMO_JWT_SECRET?.trim();
  const addonId = firefoxAddonId();
  if (!issuer || !secret || !addonId) return readBundled();
  const now = Date.now();
  if (cached && now - lastCheckAt < CHECK_INTERVAL_MILLISECONDS) return cached;
  lastCheckAt = now;
  try {
    const fromStore = await fetchFromStore(issuer, secret, addonId, dataDirectory());
    if (fromStore) {
      cached = fromStore;
      return fromStore;
    }
  } catch {}
  return cached ?? readBundled();
}

export function firefoxUpdateManifest(addonId: string, origin: string, firefoxPackage: FirefoxPackage | null): FirefoxUpdateManifest {
  const signed = firefoxPackage?.source === "store" && firefoxPackage.version ? firefoxPackage : null;
  const updates = signed
    ? [{ version: signed.version!, update_link: `${origin}${FIREFOX_PACKAGE_PATH}`, update_hash: `sha256:${createHash("sha256").update(signed.bytes).digest("hex")}` }]
    : [];
  return { addons: { [addonId]: { updates } } };
}
