import { HttpError } from "./errors";

type Env = Record<string, string | undefined>;

export type AppVersion = { major: number; minor: number; patch: number; prerelease: boolean };

const VERSION_PATTERN = /^(\d{1,6})\.(\d{1,6})\.(\d{1,6})(-[0-9A-Za-z.-]{1,40})?$/;
const DESKTOP_AGENT_PATTERN = /(?:^|\s)aveia-desktop\/(\S{1,64})(?:\s|$)/;

export function parseVersion(raw: string | null | undefined): AppVersion | null {
  const match = VERSION_PATTERN.exec(raw?.trim() ?? "");
  if (!match) return null;
  return { major: Number(match[1]), minor: Number(match[2]), patch: Number(match[3]), prerelease: match[4] !== undefined };
}

export function desktopVersion(userAgent: string | null): AppVersion | null {
  const match = DESKTOP_AGENT_PATTERN.exec(userAgent ?? "");
  return match ? parseVersion(match[1]) : null;
}

export function compareVersions(left: AppVersion, right: AppVersion): number {
  return left.major - right.major || left.minor - right.minor || left.patch - right.patch || Number(right.prerelease) - Number(left.prerelease);
}

export function minimumRecordingVersion(env: Env = process.env): AppVersion | null {
  const raw = env.AVEIA_MIN_RECORDING_VERSION?.trim();
  if (!raw) return null;
  const version = parseVersion(raw);
  if (!version || version.prerelease) throw new Error("AVEIA_MIN_RECORDING_VERSION is not a release version like 0.5.0");
  return version;
}

export function isDesktopApp(userAgent: string | null): boolean {
  return DESKTOP_AGENT_PATTERN.test(userAgent ?? "");
}

export function requireRecordingVersion(request: Request, env: Env = process.env): void {
  const minimum = minimumRecordingVersion(env);
  if (!minimum) return;
  const userAgent = request.headers.get("user-agent");
  if (!isDesktopApp(userAgent)) return;
  const version = desktopVersion(userAgent);
  if (version && compareVersions(version, minimum) >= 0) return;
  throw new HttpError(426, "update-required", "Atualize o ZumZum para gravar uma reunião nova.");
}
