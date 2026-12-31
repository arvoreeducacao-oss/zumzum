import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { legacyAnchorTarget, locateSettings, SETTINGS_ITEM_SLUGS } from "@/lib/settings-items";

const ROOT = path.resolve(__dirname, "..");
const APP_DIRECTORY = path.join(ROOT, "src", "app");
const SKIPPED_DIRECTORIES = new Set(["node_modules", "target", ".next", "dist"]);

function walk(directory: string, accept: (file: string) => boolean): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const full = path.join(directory, entry.name);
    if (entry.isDirectory()) {
      if (!SKIPPED_DIRECTORIES.has(entry.name)) found.push(...walk(full, accept));
    } else if (accept(full)) {
      found.push(full);
    }
  }
  return found;
}

function segmentsOf(file: string): string[] {
  const relative = path.relative(APP_DIRECTORY, path.dirname(file));
  if (relative === "") return [];
  return relative.split(path.sep).filter((segment) => !/^\(.+\)$/.test(segment));
}

const DYNAMIC_SEGMENT = /^\[[^\].]+\]$/;
const CATCH_ALL_SEGMENT = /^\[\.\.\.[^\]]+\]$/;
const OPTIONAL_CATCH_ALL_SEGMENT = /^\[\[\.\.\.[^\]]+\]\]$/;
const PLACEHOLDER = "*";

function segmentMatches(segment: string, wanted: string | undefined): boolean {
  return wanted === PLACEHOLDER || segment === wanted || DYNAMIC_SEGMENT.test(segment);
}

function fileServes(file: string, urlPath: string): boolean {
  const fileSegments = segmentsOf(file);
  const urlSegments = urlPath.split("/").filter(Boolean);
  const last = fileSegments[fileSegments.length - 1] ?? "";
  if (CATCH_ALL_SEGMENT.test(last) || OPTIONAL_CATCH_ALL_SEGMENT.test(last)) {
    const fixed = fileSegments.slice(0, -1);
    const minimum = fixed.length + (OPTIONAL_CATCH_ALL_SEGMENT.test(last) ? 0 : 1);
    return urlSegments.length >= minimum && fixed.every((segment, index) => segmentMatches(segment, urlSegments[index]));
  }
  if (fileSegments.length !== urlSegments.length) return false;
  return fileSegments.every((segment, index) => {
    const wanted = urlSegments[index];
    return wanted === PLACEHOLDER || segment === wanted || DYNAMIC_SEGMENT.test(segment);
  });
}

function isSlotFile(file: string): boolean {
  return path.relative(APP_DIRECTORY, file).split(path.sep).some((segment) => segment.startsWith("@"));
}

function dynamicSegmentCount(file: string): number {
  return segmentsOf(file).filter((segment) => segment.startsWith("[")).length;
}

const pages = walk(APP_DIRECTORY, (file) => path.basename(file) === "page.tsx" && !isSlotFile(file)).sort((a, b) => dynamicSegmentCount(a) - dynamicSegmentCount(b));
const routes = walk(path.join(APP_DIRECTORY, "api"), (file) => path.basename(file) === "route.ts");

function pageFor(urlPath: string): string | undefined {
  return pages.find((file) => fileServes(file, urlPath));
}

function importedComponentSources(source: string): string[] {
  const names = [...source.matchAll(/from "@\/components\/([\w-]+)"/g)].map((match) => match[1]);
  return names.map((name) => readFileSync(path.join(ROOT, "src", "components", `${name}.tsx`), "utf8"));
}

const USER_ADDRESSES = [
  "/?v=minhas",
  "/?v=compartilhadas",
  "/?tour=1",
  "/n/AbCdEfGhIjKlMnOpQrStUv",
  "/modelos",
  "/configuracoes#captura",
  "/configuracoes#apelidos",
  "/configuracoes/conexoes#extensao",
  "/configuracoes/conexoes#app",
  "/configuracoes/conexoes#agenda",
  "/configuracoes/conexoes#assistente",
  "/configuracoes/conexoes#granola",
  "/configuracoes/lixeira",
  "/lixeira",
  "/conexoes",
  "/agenda",
  "/mcp",
  "/conectar-app",
  "/conectar-extensao",
  "/times",
  ...SETTINGS_ITEM_SLUGS.map((item) => `/configuracoes/${item}`),
];

describe("every address people use today still opens a page", () => {
  it.each(USER_ADDRESSES)("%s", (address) => {
    const url = new URL(address, "http://aveia.test");
    const page = pageFor(url.pathname);
    expect(page, `no page serves ${url.pathname}`).toBeDefined();
    if (!url.hash) return;
    const settings = url.pathname.startsWith("/configuracoes") ? locateSettings(url.pathname.split("/").filter(Boolean).slice(1)) : null;
    if (settings) {
      expect(settings.legacySegment, `${address} has no old anchors to read`).not.toBeNull();
      expect(legacyAnchorTarget(settings.legacySegment ?? "", url.hash), `${url.hash} does not open a settings item`).not.toBeNull();
      return;
    }
    const anchor = `id="${url.hash.slice(1)}"`;
    const source = readFileSync(page!, "utf8");
    const holders = [source, ...importedComponentSources(source)].filter((text) => text.includes(anchor));
    expect(holders.length, `${anchor} is gone from ${path.relative(ROOT, page!)} and its components`).toBeGreaterThan(0);
  });

  it("the home page still reads the views and the tour from the address", () => {
    const home = readFileSync(pageFor("/")!, "utf8");
    expect(home).toContain('"minhas"');
    expect(home).toContain('"compartilhadas"');
    expect(home).toContain("params.tour");
  });
});

const CLIENT_DIRECTORIES = [path.join(ROOT, "desktop"), path.join(ROOT, "extension", "src")];
const CLIENT_FILE = /\.(rs|slint|js|mjs|ts)$/;
const API_PATH = /\/api\/(?:app|ext)\/[A-Za-z0-9_{}./-]*/g;
const WHOLE_AUDIO_ROUTES = ["/api/app/meetings/*/call-audio", "/api/app/meetings/*/mic-audio"];
const SOCKET_PATHS = new Set(["/api/app/dictation/live"]);

function normalizeClientPath(raw: string): string {
  const trimmed = raw.replace(/[./-]+$/, "");
  return trimmed
    .split("/")
    .map((segment) => (segment.includes("{") ? PLACEHOLDER : segment))
    .join("/");
}

function clientPaths(): string[] {
  const found = new Set<string>(WHOLE_AUDIO_ROUTES);
  for (const directory of CLIENT_DIRECTORIES) {
    for (const file of walk(directory, (candidate) => CLIENT_FILE.test(candidate))) {
      for (const match of readFileSync(file, "utf8").matchAll(API_PATH)) found.add(normalizeClientPath(match[0]));
    }
  }
  return [...found].sort();
}

describe("every endpoint the desktop app and the extension call still exists", () => {
  const called = clientPaths();

  it("finds the endpoints in the client code", () => {
    expect(called).toEqual(expect.arrayContaining(["/api/app/meetings/*/chunk", "/api/ext/me", "/api/ext/speakers", "/api/ext/chat", "/api/ext/preferences"]));
  });

  it("the live dictation socket is still served by the guard on the same path", async () => {
    const live = await import("../scripts/lib/dictation-live.mjs");
    expect([...SOCKET_PATHS]).toEqual([live.LIVE_PATH]);
  });

  it.each(called.filter((apiPath) => !SOCKET_PATHS.has(apiPath)))("%s", (apiPath) => {
    const route = routes.find((file) => fileServes(file, apiPath));
    expect(route, `no route serves ${apiPath}`).toBeDefined();
    expect(readFileSync(route!, "utf8")).toMatch(/export (const|async function) (GET|POST|PUT|PATCH|DELETE)\b/);
  });
});
