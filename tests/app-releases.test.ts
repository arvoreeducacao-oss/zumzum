import { beforeEach, describe, expect, it, vi } from "vitest";
import { compareVersions, currentAppRelease, downloadOptions, forgetAppReleaseCache, isSafeAssetName, isSafeVersion, testerAppRelease, updaterResponse, type AppRelease } from "../src/lib/app-releases";

const release: AppRelease = {
  version: "0.2.0",
  notes: "Grava o som do sistema no Linux.",
  publishedAt: "2026-10-09T12:00:00Z",
  origin: "github",
  manifest: {
    version: "0.2.0",
    platforms: {
      "darwin-aarch64": { signature: "assinatura-arm", url: "https://github.com/x/y/releases/download/desktop-v0.2.0/ZumZum_aarch64.app.tar.gz" },
      "linux-x86_64": { signature: "assinatura-linux", url: "https://github.com/x/y/releases/download/desktop-v0.2.0/ZumZum_0.2.0_amd64.AppImage" },
      "linux-x86_64-deb": { signature: "assinatura-deb", url: "https://github.com/x/y/releases/download/desktop-v0.2.0/ZumZum_0.2.0_amd64.deb" },
      "windows-x86_64": { signature: "assinatura-windows", url: "https://github.com/x/y/releases/download/desktop-v0.2.0/ZumZum_0.2.0_x64-setup.exe" },
    },
  },
  assets: [
    { name: "ZumZum_aarch64.app.tar.gz", size: 1, source: { kind: "github", apiUrl: "https://api/1", publicUrl: "https://pub/1" } },
    { name: "ZumZum_0.2.0_aarch64.dmg", size: 1, source: { kind: "github", apiUrl: "https://api/2", publicUrl: "https://pub/2" } },
    { name: "ZumZum_0.2.0_x64.dmg", size: 1, source: { kind: "github", apiUrl: "https://api/3", publicUrl: "https://pub/3" } },
    { name: "ZumZum_0.2.0_amd64.AppImage", size: 1, source: { kind: "github", apiUrl: "https://api/4", publicUrl: "https://pub/4" } },
    { name: "ZumZum_0.2.0_amd64.deb", size: 1, source: { kind: "github", apiUrl: "https://api/5", publicUrl: "https://pub/5" } },
    { name: "ZumZum-0.2.0-1.x86_64.rpm", size: 1, source: { kind: "github", apiUrl: "https://api/6", publicUrl: "https://pub/6" } },
    { name: "ZumZum_0.2.0_x64-setup.exe", size: 1, source: { kind: "github", apiUrl: "https://api/7", publicUrl: "https://pub/7" } },
    { name: "latest.json", size: 1, source: { kind: "github", apiUrl: "https://api/6", publicUrl: "https://pub/6" } },
  ],
};

describe("releases do app", () => {
  it("compara versões por número", () => {
    expect(compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(compareVersions("v1.0.0", "1.0.0")).toBe(0);
  });

  it("orders versions with a suffix before the release they prepare", () => {
    const order = ["0.4.51", "0.4.52-e2e", "0.4.52-e2e.8", "0.4.52-e2e.9", "0.4.52-e2e.10", "0.4.52-rc.1", "0.4.52", "0.4.53-e2e.1"];
    for (let index = 1; index < order.length; index += 1) {
      expect(compareVersions(order[index - 1]!, order[index]!)).toBeLessThan(0);
      expect(compareVersions(order[index]!, order[index - 1]!)).toBeGreaterThan(0);
    }
    expect(compareVersions("0.4.52-e2e.9", "v0.4.52-e2e.9")).toBe(0);
  });

  it("só aceita nomes de arquivo e versões seguros", () => {
    expect(isSafeAssetName("ZumZum_0.2.0_aarch64.dmg")).toBe(true);
    expect(isSafeAssetName("../x")).toBe(false);
    expect(isSafeAssetName("a/b")).toBe(false);
    expect(isSafeVersion("0.2.0")).toBe(true);
    expect(isSafeVersion("0.2")).toBe(false);
    expect(isSafeVersion("0.2.0; rm")).toBe(false);
  });

  it("responde ao updater só quando há versão mais nova, apontando o arquivo pro próprio servidor", () => {
    const answer = updaterResponse(release, "darwin", "aarch64", "0.1.0", "https://aveia.exemplo.com");
    expect(answer?.version).toBe("0.2.0");
    expect(answer?.platforms["darwin-aarch64"]).toEqual({ signature: "assinatura-arm", url: "https://aveia.exemplo.com/api/app/asset/0.2.0/ZumZum_aarch64.app.tar.gz" });
    expect(answer?.platforms["linux-x86_64"]).toBeUndefined();
    expect(updaterResponse(release, "darwin", "aarch64", "0.2.0", "https://aveia.exemplo.com")).toBeNull();
    expect(updaterResponse(release, "darwin", "aarch64", "0.3.0", "https://aveia.exemplo.com")).toBeNull();
    expect(updaterResponse(release, "darwin", "x86_64", "0.1.0", "https://aveia.exemplo.com")).toBeNull();
    expect(updaterResponse(null, "darwin", "aarch64", "0.1.0", "https://aveia.exemplo.com")).toBeNull();
  });

  it("o alvo genérico do app antigo leva também as entradas por instalador, para o .deb não receber o AppImage", () => {
    const answer = updaterResponse(release, "linux", "x86_64", "0.1.0", "https://aveia.exemplo.com");
    expect(Object.keys(answer?.platforms ?? {}).sort()).toEqual(["linux-x86_64", "linux-x86_64-deb"]);
    expect(answer?.platforms["linux-x86_64"]?.url).toBe("https://aveia.exemplo.com/api/app/asset/0.2.0/ZumZum_0.2.0_amd64.AppImage");
    expect(answer?.platforms["linux-x86_64-deb"]).toEqual({ signature: "assinatura-deb", url: "https://aveia.exemplo.com/api/app/asset/0.2.0/ZumZum_0.2.0_amd64.deb" });
    const deb = updaterResponse(release, "linux-deb", "x86_64", "0.1.0", "https://aveia.exemplo.com");
    expect(Object.keys(deb?.platforms ?? {})).toEqual(["linux-x86_64-deb"]);
  });

  it("escolhe o pacote do jeito que o app foi instalado e serve o Windows", () => {
    const deb = updaterResponse(release, "linux-deb", "x86_64", "0.1.0", "https://aveia.exemplo.com");
    expect(deb?.platforms["linux-x86_64-deb"]).toEqual({ signature: "assinatura-deb", url: "https://aveia.exemplo.com/api/app/asset/0.2.0/ZumZum_0.2.0_amd64.deb" });
    const appimage = updaterResponse(release, "linux-appimage", "x86_64", "0.1.0", "https://aveia.exemplo.com");
    expect(appimage?.platforms["linux-x86_64"]?.signature).toBe("assinatura-linux");
    expect(updaterResponse(release, "linux-rpm", "x86_64", "0.1.0", "https://aveia.exemplo.com")).toBeNull();
    const windows = updaterResponse(release, "windows", "x86_64", "0.1.0", "https://aveia.exemplo.com");
    expect(windows?.platforms["windows-x86_64"]?.url).toBe("https://aveia.exemplo.com/api/app/asset/0.2.0/ZumZum_0.2.0_x64-setup.exe");
    expect(updaterResponse(release, "plan9", "x86_64", "0.1.0", "https://aveia.exemplo.com")).toBeNull();
  });

  it("monta a lista de downloads por sistema a partir dos arquivos do release", () => {
    expect(downloadOptions(release).map((option) => `${option.id}:${option.name}`)).toEqual([
      "mac-arm64:ZumZum_0.2.0_aarch64.dmg",
      "mac-x64:ZumZum_0.2.0_x64.dmg",
      "windows-x64:ZumZum_0.2.0_x64-setup.exe",
      "linux-deb:ZumZum_0.2.0_amd64.deb",
      "linux-rpm:ZumZum-0.2.0-1.x86_64.rpm",
      "linux-appimage:ZumZum_0.2.0_amd64.AppImage",
    ]);
    expect(downloadOptions(null)).toEqual([]);
  });
});

describe("the prerelease channel of the app", () => {
  const env = { DATA_DIR: "/nonexistent-zumzum", AVEIA_APP_RELEASES: "x/y" };

  function githubRelease(version: string, options: { prerelease?: boolean; draft?: boolean; manifest?: boolean; tag?: string } = {}) {
    const tag = options.tag ?? `desktop-v${version}`;
    const names = ["ZumZum_0.4.52_amd64.AppImage", ...(options.manifest === false ? [] : ["latest.json"])];
    return {
      tag_name: tag,
      prerelease: options.prerelease ?? true,
      draft: options.draft ?? false,
      assets: names.map((name) => ({ name, size: 1, url: `https://api.github.com/asset/${version}/${name}`, browser_download_url: `https://github.com/x/y/releases/download/${tag}/${name}` })),
    };
  }

  function github(latest: ReturnType<typeof githubRelease> | null, listed: ReturnType<typeof githubRelease>[]) {
    return vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith("/repos/x/y/releases/latest")) return latest ? Response.json(latest) : new Response(null, { status: 404 });
      if (url.includes("/repos/x/y/releases?")) return Response.json(listed);
      const version = /\/asset\/([^/]+)\/latest\.json$/.exec(url)?.[1];
      if (!version) return new Response(null, { status: 404 });
      return Response.json({ version, platforms: { "linux-x86_64": { signature: `signed-${version}`, url: `https://github.com/x/y/releases/download/desktop-v${version}/ZumZum_0.4.52_amd64.AppImage` } } });
    }) as unknown as typeof fetch;
  }

  beforeEach(() => forgetAppReleaseCache());

  it("picks the newest published prerelease and leaves everyone else on the latest release", async () => {
    const fetchImpl = github(githubRelease("0.4.51", { prerelease: false }), [
      githubRelease("0.4.52-e2e.11", { draft: true }),
      githubRelease("0.4.52-e2e.12", { manifest: false }),
      githubRelease("9.0.0-e2e.1", { tag: "extension-v9.0.0-e2e.1" }),
      githubRelease("0.4.52-e2e.9"),
      githubRelease("0.4.52-e2e.10"),
      githubRelease("0.4.51", { prerelease: false }),
    ]);
    const tester = await testerAppRelease({ env, fetchImpl });
    expect(tester?.version).toBe("0.4.52-e2e.10");
    expect((await currentAppRelease({ env, fetchImpl }))?.version).toBe("0.4.51");
    const answer = updaterResponse(tester, "linux-appimage", "x86_64", "0.4.52-e2e.9", "https://zumzum.exemplo.com");
    expect(answer?.platforms["linux-x86_64"]).toEqual({ signature: "signed-0.4.52-e2e.10", url: "https://zumzum.exemplo.com/api/app/asset/0.4.52-e2e.10/ZumZum_0.4.52_amd64.AppImage" });
    expect(updaterResponse(tester, "linux-appimage", "x86_64", "0.4.52-e2e.10", "https://zumzum.exemplo.com")).toBeNull();
  });

  it("gives a tester the final release as soon as it is newer than the prerelease", async () => {
    const fetchImpl = github(githubRelease("0.4.52", { prerelease: false }), [githubRelease("0.4.52-e2e.10")]);
    const tester = await testerAppRelease({ env, fetchImpl });
    expect(tester?.version).toBe("0.4.52");
    expect(updaterResponse(tester, "linux-appimage", "x86_64", "0.4.52-e2e.10", "https://zumzum.exemplo.com")?.version).toBe("0.4.52");
  });

  it("falls back to the latest release when there is no prerelease to serve", async () => {
    const fetchImpl = github(githubRelease("0.4.51", { prerelease: false }), []);
    expect((await testerAppRelease({ env, fetchImpl }))?.version).toBe("0.4.51");
  });
});

describe("an install without a releases repository", () => {
  it("never asks GitHub", async () => {
    forgetAppReleaseCache();
    const fetchImpl = vi.fn() as unknown as typeof fetch;
    const env = { DATA_DIR: "/nonexistent-zumzum" };
    expect(await currentAppRelease({ env, fetchImpl, fresh: true })).toBeNull();
    expect(await testerAppRelease({ env, fetchImpl, fresh: true })).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
    forgetAppReleaseCache();
  });
});
