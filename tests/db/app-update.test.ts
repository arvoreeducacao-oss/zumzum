import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { forgetAppReleaseCache } from "@/lib/app-releases";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const BASE = "http://aveia.test";
const LATEST = "0.4.51";
const PRERELEASE = "0.4.52-e2e.9";
const PACKAGE = "ZumZum_amd64.AppImage";

function githubRelease(version: string, prerelease: boolean) {
  return {
    tag_name: `desktop-v${version}`,
    prerelease,
    draft: false,
    assets: [PACKAGE, "latest.json"].map((name) => ({ name, size: 1, url: `https://api.github.com/asset/${version}/${name}`, browser_download_url: `https://github.com/x/y/releases/download/desktop-v${version}/${name}` })),
  };
}

async function github(input: string | URL | Request): Promise<Response> {
  const url = String(input);
  if (url.endsWith("/releases/latest")) return Response.json(githubRelease(LATEST, false));
  if (url.includes("/releases?")) return Response.json([githubRelease(PRERELEASE, true), githubRelease(LATEST, false)]);
  const [, version, name] = /\/asset\/([^/]+)\/(.+)$/.exec(url) ?? [];
  if (name === "latest.json") return Response.json({ version, platforms: { "linux-x86_64": { signature: `signed-${version}`, url: `https://github.com/x/y/releases/download/desktop-v${version}/${PACKAGE}` } } });
  return new Response(`package ${version}`);
}

describe.skipIf(!hasTestDatabase)("the app update channel", () => {
  let database: TestDatabase;
  const tokens = { tester: "", testerExtension: "", other: "" };
  const previousEnv = { ...process.env };

  const askUpdate = async (version: string, token?: string) => {
    const { GET } = await import("@/app/api/app/update/[target]/[arch]/[version]/route");
    const headers: HeadersInit = token ? { authorization: `Bearer ${token}` } : {};
    return GET(new Request(`${BASE}/api/app/update/linux-appimage/x86_64/${version}`, { headers }), { params: Promise.resolve({ target: "linux-appimage", arch: "x86_64", version }) });
  };

  const askPackage = async (version: string, token?: string) => {
    const { GET } = await import("@/app/api/app/asset/[version]/[name]/route");
    const headers: HeadersInit = token ? { authorization: `Bearer ${token}` } : {};
    return GET(new Request(`${BASE}/api/app/asset/${version}/${PACKAGE}`, { headers }), { params: Promise.resolve({ version, name: PACKAGE }) });
  };

  const offered = async (response: Response) => (response.status === 204 ? null : ((await response.json()) as { version: string }).version);

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.DATA_DIR = "/nonexistent-zumzum";
    process.env.AVEIA_APP_RELEASES = "x/y";
    process.env.AVEIA_APP_RELEASES_TOKEN = "fake-releases-token";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_E2E;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    const tester = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    const other = await insertUser(database.pool, "rui.campos@exemplo.com", "Rui Campos");
    tokens.tester = (await createDeviceToken(database.pool, tester.id, "Linux da Lia", "app")).token;
    tokens.testerExtension = (await createDeviceToken(database.pool, tester.id, "Chrome da Lia", "extension")).token;
    tokens.other = (await createDeviceToken(database.pool, other.id, "Linux do Rui", "app")).token;
  });

  beforeEach(() => {
    process.env.AVEIA_E2E_EMAILS = "lia.moreira@exemplo.com";
    delete process.env.AVEIA_E2E;
    forgetAppReleaseCache();
    vi.stubGlobal("fetch", vi.fn(github));
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("offers the prerelease only to a listed person who is signed in", async () => {
    expect(await offered(await askUpdate("0.4.50", tokens.tester))).toBe(PRERELEASE);
    expect(await offered(await askUpdate("0.4.50", tokens.other))).toBe(LATEST);
    expect(await offered(await askUpdate("0.4.50", tokens.testerExtension))).toBe(LATEST);
    expect(await offered(await askUpdate("0.4.50", "not-a-token-of-anyone"))).toBe(LATEST);
    expect(await offered(await askUpdate("0.4.50"))).toBe(LATEST);
    expect((await askUpdate(LATEST, tokens.other)).status).toBe(204);
    expect((await askUpdate(PRERELEASE, tokens.tester)).status).toBe(204);
  });

  it("keeps the prerelease for the list even when the encryption is on for everyone", async () => {
    process.env.AVEIA_E2E = "on";
    expect(await offered(await askUpdate("0.4.50", tokens.other))).toBe(LATEST);
    expect(await offered(await askUpdate("0.4.50", tokens.tester))).toBe(PRERELEASE);
  });

  it("hands the prerelease package to the same people and never lets it be cached on the way", async () => {
    const mine = await askPackage(PRERELEASE, tokens.tester);
    expect(mine.status).toBe(200);
    expect(mine.headers.get("cache-control")).toBe("private, no-store");
    expect(await mine.text()).toBe(`package ${PRERELEASE}`);
    expect((await askPackage(PRERELEASE, tokens.other)).status).toBe(404);
    expect((await askPackage(PRERELEASE)).status).toBe(404);
    const open = await askPackage(LATEST);
    expect(open.status).toBe(200);
    expect(open.headers.get("cache-control")).toBe("public, max-age=3600");
  });
});
