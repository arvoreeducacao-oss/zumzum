import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { zipFiles } from "./zip.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

export const SOURCE = join(HERE, "src");
export const AVEIA_MARK = "__AVEIA_ORIGIN__";
export const ADDON_ID_MARK = "__AVEIA_ADDON_ID__";
export const EXTENSION_FILES = ["aveia-connect.js", "aveia-origin.js", "background.js", "content.js", "destinations.js", "meet-chat.js", "meet-captions.js", "meet-chat-feed.js", "meet-page.js", "options.css", "options.html", "options.js", "popup.css", "popup.html", "popup.js", "servers.js", "speaker-turns.js", "texts.js"];
export const CHROME_PACKAGE = "aveia-chrome.zip";
export const STORE_PACKAGE = "zumzum-chrome-store.zip";
export const FIREFOX_PACKAGE = "aveia-firefox.xpi";
export const FIREFOX_FOLDER = "firefox";
export const STORE_FOLDER = "chrome-store";

export function aveiaOriginOf(address) {
  let parsed;
  try { parsed = new URL(String(address || "").trim()); } catch { return ""; }
  return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.origin : "";
}

export function isAddonId(text) {
  return /^([A-Za-z0-9._+-]*@[A-Za-z0-9.-]+|\{[0-9A-Fa-f-]{36}\})$/.test(String(text || ""));
}

export function addonIdOf(address, configured = "") {
  const origin = aveiaOriginOf(address);
  if (!origin) return "";
  const chosen = String(configured || "").trim();
  return chosen || `aveia@${new URL(origin).hostname}`;
}

export function pointAtAveia(text, address, addonId = "") {
  const origin = aveiaOriginOf(address);
  return String(text).split(AVEIA_MARK).join(origin).split(ADDON_ID_MARK).join(addonIdOf(origin, addonId));
}

export function manifestFor(text, address, shape = (manifest) => manifest, addonId = "") {
  const read = JSON.parse(pointAtAveia(text, address, addonId));
  return `${JSON.stringify(shape(read), null, 2)}\n`;
}

function fontsIn(from) {
  return readdirSync(join(from, "fonts")).filter((name) => /\.(ttf|txt)$/.test(name)).map((name) => ({ name: `fonts/${name}`, data: readFileSync(join(from, "fonts", name)) }));
}

function localesIn(from) {
  return readdirSync(join(from, "_locales")).map((name) => ({ name: `_locales/${name}/messages.json`, data: readFileSync(join(from, "_locales", name, "messages.json")) }));
}

function iconsIn(from) {
  return readdirSync(join(from, "icons")).filter((name) => /\.(png|svg)$/.test(name)).map((name) => ({ name: `icons/${name}`, data: readFileSync(join(from, "icons", name)) }));
}

export function buildFiles({ from = SOURCE, manifest, aveia, shape, addonId = "" }) {
  const files = EXTENSION_FILES.map((name) => ({ name, data: Buffer.from(pointAtAveia(readFileSync(join(from, name), "utf8"), aveia, addonId)) }));
  files.push({ name: "manifest.json", data: Buffer.from(manifestFor(readFileSync(join(from, manifest), "utf8"), aveia, shape, addonId)) });
  return [...files, ...localesIn(from), ...iconsIn(from), ...fontsIn(from)];
}

function writeFiles(into, files) {
  for (const file of files) {
    mkdirSync(dirname(join(into, file.name)), { recursive: true });
    writeFileSync(join(into, file.name), file.data);
  }
}

export function writeExtension({ from = SOURCE, into, manifest, aveia, shape, addonId = "" }) {
  writeFiles(into, buildFiles({ from, manifest, aveia, shape, addonId }));
}

export function versionOf(from = SOURCE) {
  return JSON.parse(readFileSync(join(from, "manifest.chrome.json"), "utf8")).version;
}

const withoutServer = ({ host_permissions: hosts, ...manifest }) => ({ ...manifest, host_permissions: hosts.filter((host) => host.startsWith("https://")) });

export function packForStore({ out, from = SOURCE } = {}) {
  const into = resolve(out || join("data", "extension"));
  const folder = join(into, STORE_FOLDER);
  const files = buildFiles({ from, manifest: "manifest.chrome.json", aveia: "", shape: withoutServer });
  const zip = join(into, STORE_PACKAGE);
  mkdirSync(into, { recursive: true });
  rmSync(folder, { recursive: true, force: true });
  writeFiles(folder, files);
  writeFileSync(zip, zipFiles(files));
  return { ok: true, version: versionOf(from), zip, folder };
}

export function buildPackages({ address, from = SOURCE, addonId = "" }) {
  const aveia = aveiaOriginOf(address);
  if (!aveia) return { error: address ? `${address} is not an https address` : "no ZumZum address: pass --aveia https://… or set AVEIA_EXTENSION_ORIGIN or AVEIA_PUBLIC_URL" };
  const chosenId = String(addonId || "").trim();
  if (chosenId && !isAddonId(chosenId)) return { error: `${chosenId} is not a Firefox add-on ID` };
  const chrome = buildFiles({ from, manifest: "manifest.chrome.json", aveia, addonId: chosenId, shape: (manifest) => Object.fromEntries(Object.entries(manifest).filter(([name]) => name !== "key")) });
  const firefox = buildFiles({ from, manifest: "manifest.firefox.json", aveia, addonId: chosenId });
  return { ok: true, aveia, addonId: addonIdOf(aveia, chosenId), version: versionOf(from), chrome: zipFiles(chrome), firefox: zipFiles(firefox), firefoxFiles: firefox };
}

export function pack({ address = "", addonId = "", out, from = SOURCE, env = process.env } = {}) {
  const built = buildPackages({ address: address || env.AVEIA_EXTENSION_ORIGIN || env.AVEIA_PUBLIC_URL || "", addonId: addonId || env.AMO_ADDON_ID || "", from });
  if (built.error) return built;
  const into = resolve(out || join(env.DATA_DIR || "data", "extension"));
  mkdirSync(into, { recursive: true });
  const chrome = join(into, CHROME_PACKAGE);
  const firefox = join(into, FIREFOX_PACKAGE);
  const firefoxDir = join(into, FIREFOX_FOLDER);
  writeFileSync(chrome, built.chrome);
  writeFileSync(firefox, built.firefox);
  rmSync(firefoxDir, { recursive: true, force: true });
  writeFiles(firefoxDir, built.firefoxFiles);
  return { ok: true, aveia: built.aveia, addonId: built.addonId, version: built.version, chrome, firefox, firefoxDir };
}

function asked(args) {
  const said = {};
  for (let at = 0; at < args.length; at++) {
    if (args[at] === "--store") { said.store = true; continue; }
    const [name, joined] = args[at].split("=", 2);
    const field = { "--aveia": "address", "--out": "out", "--addon-id": "addonId" }[name];
    if (!field) return { error: `unknown argument ${args[at]}` };
    const value = joined ?? args[++at];
    if (!value) return { error: `${name} needs a value` };
    said[field] = value;
  }
  return said;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const said = asked(process.argv.slice(2));
  const done = said.error ? said : said.store ? packForStore(said) : pack(said);
  if (done.error) { process.stderr.write(`pack: ${done.error}\n`); process.exit(1); }
  if (said.store) process.stdout.write(`ZumZum ${done.version} for the Chrome Web Store\n${done.zip}\n${done.folder}\n`);
  else process.stdout.write(`ZumZum ${done.version} for ${done.aveia} (${done.addonId})\n${done.chrome}\n${done.firefox}\n${done.firefoxDir}\n`);
}
