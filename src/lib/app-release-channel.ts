import { currentAppRelease, testerAppRelease, type AppRelease } from "./app-releases";
import { allowedDomains } from "./config";
import { getPool } from "./db";
import { listedForEndToEnd } from "./e2e-keys";
import { extractBearerToken } from "./identity";
import { resolveDeviceUser } from "./users";

async function askedByTester(request: Request): Promise<boolean> {
  if (!extractBearerToken(request.headers)) return false;
  try {
    const user = await resolveDeviceUser(getPool(), request.headers, allowedDomains(), "app");
    return user !== null && listedForEndToEnd(user);
  } catch (error) {
    console.error("[aveia] could not tell who asked for the app update, serving the latest release", error);
    return false;
  }
}

export async function appReleaseFor(request: Request): Promise<AppRelease | null> {
  return (await askedByTester(request)) ? testerAppRelease() : currentAppRelease();
}
