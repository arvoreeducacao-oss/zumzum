import { readdir, readFile, stat } from "node:fs/promises";
import path from "node:path";
import { dataDirectory } from "./extension-packages";

const GITHUB_API = "https://api.github.com";
const CACHE_MILLISECONDS = 10 * 60 * 1000;
const EMPTY_CACHE_MILLISECONDS = 60 * 1000;
const PRERELEASES_READ = 30;
const MANIFEST_NAME = "latest.json";
const SAFE_ASSET_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,120}$/;
const SAFE_VERSION = /^[0-9]+\.[0-9]+\.[0-9]+(-[A-Za-z0-9.-]+)?$/;

export type PlatformKey = string;

export type ReleaseAsset = { name: string; size: number; source: { kind: "local"; path: string } | { kind: "github"; apiUrl: string; publicUrl: string } };

export type UpdaterManifest = {
  version: string;
  notes?: string;
  pub_date?: string;
  platforms: Partial<Record<PlatformKey, { signature: string; url: string }>>;
};

export type AppRelease = {
  version: string;
  notes: string;
  publishedAt: string | null;
  origin: "local" | "github";
  manifest: UpdaterManifest | null;
  assets: ReleaseAsset[];
};

export type DownloadOption = { id: "mac-arm64" | "mac-x64" | "windows-x64" | "linux-deb" | "linux-rpm" | "linux-appimage"; label: string; hint: string; name: string };

type Env = Record<string, string | undefined>;

type Settings = { repo: string | null; token: string | undefined; directory: string };

function settings(env: Env = process.env): Settings {
  return {
    repo: env.AVEIA_APP_RELEASES?.trim() || null,
    token: env.AVEIA_APP_RELEASES_TOKEN?.trim() || undefined,
    directory: path.join(dataDirectory(env), "app"),
  };
}

export function isSafeAssetName(name: string): boolean {
  return SAFE_ASSET_NAME.test(name) && !name.includes("..");
}

export function isSafeVersion(version: string): boolean {
  return SAFE_VERSION.test(version);
}

function splitVersion(value: string): { numbers: number[]; suffix: string[] } {
  const clean = value.replace(/^v/, "");
  const dash = clean.indexOf("-");
  const core = dash === -1 ? clean : clean.slice(0, dash);
  return { numbers: core.split(".").map((part) => Number.parseInt(part, 10) || 0), suffix: dash === -1 ? [] : clean.slice(dash + 1).split(".") };
}

function compareSuffixes(left: string[], right: string[]): number {
  if (left.length === 0 || right.length === 0) return Math.sign(right.length - left.length);
  for (let index = 0; index < Math.max(left.length, right.length); index += 1) {
    const a = left[index];
    const b = right[index];
    if (a === undefined) return -1;
    if (b === undefined) return 1;
    const numericA = /^\d+$/.test(a);
    const numericB = /^\d+$/.test(b);
    if (numericA && numericB && Number(a) !== Number(b)) return Number(a) - Number(b);
    if (numericA !== numericB) return numericA ? -1 : 1;
    if (!numericA && a !== b) return a < b ? -1 : 1;
  }
  return 0;
}

export function compareVersions(left: string, right: string): number {
  const a = splitVersion(left);
  const b = splitVersion(right);
  for (let index = 0; index < Math.max(a.numbers.length, b.numbers.length); index += 1) {
    const difference = (a.numbers[index] ?? 0) - (b.numbers[index] ?? 0);
    if (difference !== 0) return difference;
  }
  return compareSuffixes(a.suffix, b.suffix);
}

function parseManifest(raw: unknown): UpdaterManifest | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Record<string, unknown>;
  if (typeof candidate.version !== "string" || !candidate.platforms || typeof candidate.platforms !== "object") return null;
  const platforms: UpdaterManifest["platforms"] = {};
  for (const [key, value] of Object.entries(candidate.platforms as Record<string, unknown>)) {
    if (!value || typeof value !== "object") continue;
    const entry = value as Record<string, unknown>;
    if (typeof entry.signature === "string" && typeof entry.url === "string") {
      platforms[key as PlatformKey] = { signature: entry.signature, url: entry.url };
    }
  }
  return {
    version: candidate.version.replace(/^v/, ""),
    notes: typeof candidate.notes === "string" ? candidate.notes : undefined,
    pub_date: typeof candidate.pub_date === "string" ? candidate.pub_date : undefined,
    platforms,
  };
}

async function readLocalRelease(directory: string): Promise<AppRelease | null> {
  let manifestText: string;
  try {
    manifestText = await readFile(path.join(directory, MANIFEST_NAME), "utf8");
  } catch {
    return null;
  }
  let manifest: UpdaterManifest | null = null;
  try {
    manifest = parseManifest(JSON.parse(manifestText));
  } catch {
    manifest = null;
  }
  if (!manifest) return null;
  const names = (await readdir(directory)).filter((name) => isSafeAssetName(name) && name !== MANIFEST_NAME);
  const assets: ReleaseAsset[] = [];
  for (const name of names) {
    const file = path.join(directory, name);
    const info = await stat(file);
    if (info.isFile()) assets.push({ name, size: info.size, source: { kind: "local", path: file } });
  }
  return { version: manifest.version, notes: manifest.notes ?? "", publishedAt: manifest.pub_date ?? null, origin: "local", manifest, assets };
}

function githubHeaders(token: string | undefined, accept = "application/vnd.github+json"): Record<string, string> {
  const headers: Record<string, string> = { accept, "x-github-api-version": "2022-11-28", "user-agent": "aveia" };
  if (token) headers.authorization = `Bearer ${token}`;
  return headers;
}

type GithubRelease = {
  draft?: boolean;
  prerelease?: boolean;
  tag_name?: string;
  name?: string;
  body?: string;
  published_at?: string;
  assets?: { name?: string; size?: number; url?: string; browser_download_url?: string }[];
};

function tagVersion(release: GithubRelease): string {
  return (release.tag_name ?? "").replace(/^desktop-v/, "").replace(/^v/, "");
}

async function askGithub(url: string, token: string | undefined, fetchImpl: typeof fetch): Promise<unknown> {
  const response = await fetchImpl(url, { headers: githubHeaders(token), signal: AbortSignal.timeout(15000) });
  return response.ok ? response.json() : null;
}

async function readGithubRelease({ repo, token }: Settings, fetchImpl: typeof fetch): Promise<AppRelease | null> {
  if (!repo) return null;
  const release = (await askGithub(`${GITHUB_API}/repos/${repo}/releases/latest`, token, fetchImpl)) as GithubRelease | null;
  return release ? describeGithubRelease(release, token, fetchImpl) : null;
}

async function readGithubPrerelease({ repo, token }: Settings, fetchImpl: typeof fetch): Promise<AppRelease | null> {
  if (!repo) return null;
  const listed = await askGithub(`${GITHUB_API}/repos/${repo}/releases?per_page=${PRERELEASES_READ}`, token, fetchImpl);
  if (!Array.isArray(listed)) return null;
  const [newest] = (listed as GithubRelease[])
    .filter((release) => release.prerelease === true && release.draft !== true && release.tag_name?.startsWith("desktop-v") && isSafeVersion(tagVersion(release)))
    .filter((release) => (release.assets ?? []).some((asset) => asset.name === MANIFEST_NAME))
    .sort((left, right) => compareVersions(tagVersion(right), tagVersion(left)));
  return newest ? describeGithubRelease(newest, token, fetchImpl) : null;
}

async function describeGithubRelease(release: GithubRelease, token: string | undefined, fetchImpl: typeof fetch): Promise<AppRelease | null> {
  const assets: ReleaseAsset[] = [];
  for (const asset of release.assets ?? []) {
    if (!asset.name || !asset.url || !asset.browser_download_url || !isSafeAssetName(asset.name)) continue;
    assets.push({ name: asset.name, size: asset.size ?? 0, source: { kind: "github", apiUrl: asset.url, publicUrl: asset.browser_download_url } });
  }
  const manifestAsset = assets.find((asset) => asset.name === MANIFEST_NAME);
  let manifest: UpdaterManifest | null = null;
  if (manifestAsset && manifestAsset.source.kind === "github") {
    const manifestResponse = await fetchImpl(manifestAsset.source.apiUrl, { headers: githubHeaders(token, "application/octet-stream"), signal: AbortSignal.timeout(15000) });
    if (manifestResponse.ok) {
      try {
        manifest = parseManifest(await manifestResponse.json());
      } catch {
        manifest = null;
      }
    }
  }
  const version = manifest?.version ?? tagVersion(release);
  if (!isSafeVersion(version)) return null;
  return { version, notes: release.body ?? manifest?.notes ?? "", publishedAt: release.published_at ?? manifest?.pub_date ?? null, origin: "github", manifest, assets };
}

type ReleaseOptions = { env?: Env; fetchImpl?: typeof fetch; now?: number; fresh?: boolean };
type Channel = "latest" | "prerelease";

const cached = new Map<Channel, { at: number; release: AppRelease | null }>();

async function readThroughCache(channel: Channel, options: ReleaseOptions, read: (config: Settings, fetchImpl: typeof fetch) => Promise<AppRelease | null>): Promise<AppRelease | null> {
  const now = options.now ?? Date.now();
  const kept = cached.get(channel);
  if (!options.fresh && kept && now - kept.at < (kept.release ? CACHE_MILLISECONDS : EMPTY_CACHE_MILLISECONDS)) return kept.release;
  let release: AppRelease | null = null;
  try {
    release = await read(settings(options.env), options.fetchImpl ?? fetch);
  } catch {
    release = null;
  }
  cached.set(channel, { at: now, release });
  return release;
}

export async function currentAppRelease(options: ReleaseOptions = {}): Promise<AppRelease | null> {
  return readThroughCache("latest", options, async (config, fetchImpl) => (await readLocalRelease(config.directory)) ?? (await readGithubRelease(config, fetchImpl)));
}

export async function testerAppRelease(options: ReleaseOptions = {}): Promise<AppRelease | null> {
  const latest = await currentAppRelease(options);
  if (latest?.origin === "local") return latest;
  const prerelease = await readThroughCache("prerelease", options, (config, fetchImpl) => readGithubPrerelease(config, fetchImpl));
  if (!latest || !prerelease) return prerelease ?? latest;
  return compareVersions(prerelease.version, latest.version) > 0 ? prerelease : latest;
}

export function forgetAppReleaseCache(): void {
  cached.clear();
}

export function assetFileName(url: string): string {
  try {
    const segments = new URL(url).pathname.split("/");
    return decodeURIComponent(segments[segments.length - 1] ?? "");
  } catch {
    return "";
  }
}

const INSTALLER_TARGETS: Record<string, { os: string; installer: string | null }> = {
  darwin: { os: "darwin", installer: null },
  linux: { os: "linux", installer: null },
  windows: { os: "windows", installer: null },
  "linux-appimage": { os: "linux", installer: "appimage" },
  "linux-deb": { os: "linux", installer: "deb" },
  "linux-rpm": { os: "linux", installer: "rpm" },
  "windows-nsis": { os: "windows", installer: "nsis" },
};

export function isUpdaterTarget(target: string): boolean {
  return Object.hasOwn(INSTALLER_TARGETS, target);
}

export function updaterResponse(release: AppRelease | null, target: string, arch: string, currentVersion: string, baseUrl: string): UpdaterManifest | null {
  if (!release?.manifest) return null;
  const wanted = INSTALLER_TARGETS[target];
  if (!wanted) return null;
  const base = `${wanted.os}-${arch}`;
  const candidates = wanted.installer ? [`${base}-${wanted.installer}`, ...(wanted.installer === "appimage" || wanted.installer === "nsis" ? [base] : [])] : [base];
  const key = candidates.find((candidate) => release.manifest?.platforms[candidate]);
  const platform = key ? release.manifest.platforms[key] : undefined;
  if (!key || !platform) return null;
  if (isSafeVersion(currentVersion) && compareVersions(release.version, currentVersion) <= 0) return null;
  const manifest = release.manifest;
  const servedEntry = (entryKey: string) => {
    const entry = manifest.platforms[entryKey];
    if (!entry) return null;
    const name = assetFileName(entry.url);
    if (!isSafeAssetName(name) || !release.assets.some((asset) => asset.name === name)) return null;
    return { signature: entry.signature, url: `${baseUrl}/api/app/asset/${encodeURIComponent(release.version)}/${encodeURIComponent(name)}` };
  };
  const main = servedEntry(key);
  if (!main) return null;
  const platforms: UpdaterManifest["platforms"] = { [key]: main };
  if (!wanted.installer) {
    for (const installerKey of Object.keys(manifest.platforms).filter((candidate) => candidate.startsWith(`${base}-`))) {
      const entry = servedEntry(installerKey);
      if (entry) platforms[installerKey] = entry;
    }
  }
  return {
    version: release.version,
    notes: release.notes || undefined,
    pub_date: release.publishedAt ?? undefined,
    platforms,
  };
}

const DOWNLOAD_PATTERNS: { id: DownloadOption["id"]; label: string; hint: string; test: (name: string) => boolean }[] = [
  { id: "mac-arm64", label: "Mac com Apple Silicon", hint: "M1, M2, M3 ou M4 · .dmg", test: (name) => /aarch64\.dmg$/i.test(name) },
  { id: "mac-x64", label: "Mac com Intel", hint: ".dmg", test: (name) => /x64\.dmg$/i.test(name) },
  { id: "windows-x64", label: "Windows", hint: "Windows 10 ou 11 · instalador .exe", test: (name) => /x64-setup\.exe$/i.test(name) },
  { id: "linux-deb", label: "Linux (.deb)", hint: "Ubuntu, Debian, Zorin, Mint e Pop!_OS", test: (name) => /amd64\.deb$/i.test(name) },
  { id: "linux-rpm", label: "Linux (.rpm)", hint: "Fedora, openSUSE e Red Hat", test: (name) => /x86_64\.rpm$/i.test(name) },
  { id: "linux-appimage", label: "Linux (AppImage)", hint: "qualquer distribuição, sem instalar · recebe atualização sozinho", test: (name) => /amd64\.AppImage$/i.test(name) },
];

export function downloadOptions(release: AppRelease | null): DownloadOption[] {
  if (!release) return [];
  const options: DownloadOption[] = [];
  for (const pattern of DOWNLOAD_PATTERNS) {
    const asset = release.assets.find((candidate) => pattern.test(candidate.name));
    if (asset) options.push({ id: pattern.id, label: pattern.label, hint: pattern.hint, name: asset.name });
  }
  return options;
}

export function assetPath(version: string, name: string): string {
  return `/api/app/asset/${encodeURIComponent(version)}/${encodeURIComponent(name)}`;
}

export async function openAsset(release: AppRelease, name: string, env: Env = process.env, fetchImpl: typeof fetch = fetch): Promise<{ kind: "redirect"; url: string } | { kind: "stream"; body: ReadableStream<Uint8Array>; size: number | null } | null> {
  const asset = release.assets.find((candidate) => candidate.name === name);
  if (!asset) return null;
  if (asset.source.kind === "local") {
    const bytes = await readFile(asset.source.path);
    return { kind: "stream", body: new Blob([bytes]).stream(), size: bytes.length };
  }
  const token = settings(env).token;
  if (!token) return { kind: "redirect", url: asset.source.publicUrl };
  const response = await fetchImpl(asset.source.apiUrl, { headers: githubHeaders(token, "application/octet-stream"), signal: AbortSignal.timeout(60000) });
  if (!response.ok || !response.body) return null;
  const length = Number(response.headers.get("content-length"));
  return { kind: "stream", body: response.body, size: Number.isFinite(length) && length > 0 ? length : null };
}
