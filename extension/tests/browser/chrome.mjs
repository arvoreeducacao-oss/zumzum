import { execFileSync, spawn } from "node:child_process";
import { createHash, createPublicKey, generateKeyPairSync } from "node:crypto";
import { cpSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";

const CHROME = process.env.CHROME_BIN || "google-chrome";
const EXTERNAL_EXTENSIONS = process.env.CHROME_EXTERNAL_EXTENSIONS || "/opt/google/chrome/extensions";
const FIRST_PORT = 9333;
const ANSWER_MS = 15000;
let opened = 0;

const within = (promise, what, ms = ANSWER_MS) => {
  let timer;
  return Promise.race([promise, new Promise((_, fail) => { timer = setTimeout(() => fail(new Error(`${what} took more than ${ms} ms`)), ms); })]).finally(() => clearTimeout(timer));
};

export async function until(what, read, seconds = 20) {
  const end = Date.now() + seconds * 1000;
  let last;
  while (Date.now() < end) {
    try { last = await read(); if (last) return last; } catch (wrong) { last = wrong; }
    await sleep(200);
  }
  throw new Error(`waited ${seconds}s for ${what}; last: ${last instanceof Error ? last.message : JSON.stringify(last)}`);
}

export function signer() {
  const { privateKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
  const folder = mkdtempSync(join(tmpdir(), "zumzum-crx-"));
  const key = join(folder, "key.pem");
  writeFileSync(key, privateKey.export({ type: "pkcs8", format: "pem" }));
  const publicKey = createPublicKey(privateKey).export({ type: "spki", format: "der" });
  const id = [...createHash("sha256").update(publicKey).digest("hex").slice(0, 32)].map((digit) => String.fromCharCode(97 + Number.parseInt(digit, 16))).join("");
  const sign = (source, name) => {
    const unpacked = join(folder, name);
    cpSync(source, unpacked, { recursive: true });
    try { execFileSync(CHROME, ["--no-sandbox", `--user-data-dir=${join(folder, "packer")}`, `--pack-extension=${unpacked}`, `--pack-extension-key=${key}`], { stdio: "ignore", timeout: 60000 }); } catch {}
    const crx = join(folder, `${name}-signed.crx`);
    renameSync(`${unpacked}.crx`, crx);
    return { crx, version: JSON.parse(readFileSync(join(unpacked, "manifest.json"), "utf8")).version };
  };
  return { id, sign };
}

export function offer(id, { crx, version }) {
  mkdirSync(EXTERNAL_EXTENSIONS, { recursive: true });
  writeFileSync(join(EXTERNAL_EXTENSIONS, `${id}.json`), JSON.stringify({ external_crx: crx, external_version: version }));
}

export function hasOnDisk(profile, id, version) {
  const folder = join(profile, "Default", "Extensions", id);
  return existsSync(folder) && readdirSync(folder).some((name) => name.startsWith(`${version}_`));
}

export function disabledBecause(profile, id) {
  const kept = ["Preferences", "Secure Preferences"].map((name) => join(profile, "Default", name)).filter(existsSync);
  return kept.flatMap((path) => JSON.parse(readFileSync(path, "utf8")).extensions?.settings?.[id]?.disable_reasons ?? []);
}

export const newProfile = () => mkdtempSync(join(tmpdir(), "zumzum-profile-"));
export const dropProfile = (profile) => { try { rmSync(profile, { recursive: true, force: true }); } catch {} };

async function attach(url) {
  const socket = new WebSocket(url);
  await within(new Promise((ready, fail) => { socket.addEventListener("open", ready, { once: true }); socket.addEventListener("error", () => fail(new Error("no debugger")), { once: true }); }), "the debugger");
  const waiting = new Map();
  let count = 0;
  socket.addEventListener("message", ({ data }) => {
    const said = JSON.parse(data);
    const one = waiting.get(said.id);
    if (!one) return;
    waiting.delete(said.id);
    if (said.error) one.fail(new Error(said.error.message));
    else one.done(said.result);
  });
  const send = (method, params = {}) => within(new Promise((done, fail) => { waiting.set(++count, { done, fail }); socket.send(JSON.stringify({ id: count, method, params })); }), `${method} ${params.expression || ""}`);
  return { send, close: () => socket.close() };
}

async function pageAt(target) {
  const { send, close } = await attach(target.webSocketDebuggerUrl);
  const run = async (expression) => {
    const { result, exceptionDetails } = await send("Runtime.evaluate", { expression: `(async () => (${expression}))()`, awaitPromise: true, returnByValue: true, userGesture: false });
    if (exceptionDetails) throw new Error(exceptionDetails.exception?.description || exceptionDetails.text);
    return result.value;
  };
  const boxOf = (selector) => run(`(() => { const box = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect(); return { x: box.x + box.width / 2, y: box.y + box.height / 2 }; })()`);
  return {
    run,
    close,
    send,
    async click(selector) {
      const at = await boxOf(selector);
      for (const type of ["mousePressed", "mouseReleased"]) await send("Input.dispatchMouseEvent", { type, ...at, button: "left", clickCount: 1 });
    },
    async type(selector, text) {
      await run(`document.querySelector(${JSON.stringify(selector)}).select()`);
      await send("Input.insertText", { text });
    },
    async shoot(path, size) {
      if (size) await send("Emulation.setDeviceMetricsOverride", { ...size, deviceScaleFactor: 2, mobile: false });
      const { data } = await send("Page.captureScreenshot", { format: "png" });
      writeFileSync(path, Buffer.from(data, "base64"));
    },
  };
}

export async function openChrome({ profile, port, lang = "en-US" }) {
  const debugPort = FIRST_PORT + opened++;
  const chrome = spawn(CHROME, [
    "--no-sandbox", "--no-first-run", "--no-default-browser-check", "--disable-search-engine-choice-screen", "--disable-sync",
    `--remote-debugging-port=${debugPort}`, `--user-data-dir=${profile}`, `--lang=${lang}`, "--window-size=1280,900", "--window-position=0,0",
    "--ignore-certificate-errors", `--host-resolver-rules=MAP *.example 127.0.0.1:${port}, MAP meet.google.com 127.0.0.1:${port}`, "about:blank",
  ], { stdio: "ignore", env: { ...process.env, LANGUAGE: lang } });
  const ended = new Promise((done) => chrome.once("exit", done));
  const targets = async () => (await fetch(`http://127.0.0.1:${debugPort}/json/list`, { signal: AbortSignal.timeout(ANSWER_MS) })).json();
  await until("chrome", targets);
  const open = async (url) => {
    const res = await fetch(`http://127.0.0.1:${debugPort}/json/new?${encodeURIComponent(url)}`, { method: "PUT", signal: AbortSignal.timeout(ANSWER_MS) });
    const page = await pageAt(await res.json());
    await until(`${url} to load`, () => page.run(`document.readyState === "complete" && location.href !== "about:blank"`));
    return page;
  };
  const find = async (start) => pageAt(await until(`a page at ${start}`, async () => (await targets()).find((one) => one.type === "page" && one.url.startsWith(start))));
  const close = async () => {
    const { webSocketDebuggerUrl } = await (await fetch(`http://127.0.0.1:${debugPort}/json/version`)).json();
    const browser = await attach(webSocketDebuggerUrl);
    browser.send("Browser.close").catch(() => {});
    await within(ended, "closing chrome");
    browser.close();
  };
  const kill = () => { chrome.kill("SIGKILL"); return ended; };
  return { open, find, targets, close, kill };
}
