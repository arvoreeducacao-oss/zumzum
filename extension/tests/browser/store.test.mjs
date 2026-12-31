import test, { after, before } from "node:test";
import assert from "node:assert/strict";
import { cpSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { packForStore } from "../../pack.mjs";
import { disabledBecause, dropProfile, hasOnDisk, newProfile, offer, openChrome, signer, until } from "./chrome.mjs";
import { answerPrompt, screenshot } from "./prompt.mjs";
import { OTHER, STRANGER, TEAM, openWorld } from "./world.mjs";

const PUBLISHED = process.env.PUBLISHED_EXTENSION;
const CONNECT = "/conectar-extensao";
const MORE_PERMISSIONS = 2;
const LAUNCHES = 3;
let world;
let signed;

const POPUP = { width: 360, height: 420 };
const shotAt = (name) => join(process.env.SHOTS_DIR || tmpdir(), `${name}.png`);
const readManifest = (folder) => JSON.parse(readFileSync(join(folder, "manifest.json"), "utf8"));

before(async () => {
  assert.ok(PUBLISHED, "PUBLISHED_EXTENSION is the unpacked extension people have today");
  world = await openWorld();
  const { id, sign } = signer();
  const store = packForStore({ out: mkdtempSync(join(tmpdir(), "zumzum-store-")) }).folder;
  const greedy = join(mkdtempSync(join(tmpdir(), "zumzum-greedy-")), "greedy");
  cpSync(store, greedy, { recursive: true });
  const manifest = readManifest(greedy);
  writeFileSync(join(greedy, "manifest.json"), JSON.stringify({ ...manifest, host_permissions: [...manifest.host_permissions, "https://bank.example/*"] }));
  signed = { id, store, published: sign(PUBLISHED, "published"), next: sign(store, "next"), greedy: sign(greedy, "greedy") };
});

after(() => world?.close());

async function start(t, profile) {
  const chrome = await openChrome({ profile, port: world.port });
  t.after(async () => {
    screenshot(`end-of-${t.name.slice(0, 24).replace(/\W+/g, "-")}`);
    await chrome.kill();
  });
  return chrome;
}

async function install(t, profile, { crx, version }) {
  offer(signed.id, { crx, version });
  let running = "";
  for (let launch = 0; launch < LAUNCHES; launch += 1) {
    const chrome = await start(t, profile);
    await until(`${version} on disk`, () => hasOnDisk(profile, signed.id, version), 30);
    await sleep(1500);
    const popup = await chrome.open(`chrome-extension://${signed.id}/popup.html`);
    running = await popup.run("chrome.runtime.getManifest().version");
    if (running === version) return { chrome, popup };
    await chrome.close();
  }
  throw new Error(`Chrome still runs ${running}, not ${version}`);
}

const stateOf = (page) => page.run(`chrome.runtime.sendMessage({ type: "aveia-state", refresh: true })`);
const keptIn = (page) => page.run("chrome.storage.local.get()");
const titleOf = (page, title) => until(`the title ${title}`, () => page.run(`document.title === ${JSON.stringify(title)}`));
const saidIn = (page, text) => until(`the page to say ${text}`, () => page.run(`document.querySelector("#said").textContent === ${JSON.stringify(text)}`));

test("the update shows no new warning, and the test would see one", async (t) => {
  const profile = newProfile();
  t.after(() => dropProfile(profile));
  const { chrome, popup } = await install(t, profile, signed.published);
  const warningsOf = (folder) => popup.run(`chrome.management.getPermissionWarningsByManifest(${JSON.stringify(readFileSync(join(folder, "manifest.json"), "utf8"))})`);
  const published = await warningsOf(PUBLISHED);
  const next = await warningsOf(signed.store);
  console.log(JSON.stringify({ published, next }));
  assert.equal(published.length, 1);
  assert.equal(next.length, 1);
  assert.match(next[0], /meet\.google\.com/);
  await chrome.close();

  offer(signed.id, signed.greedy);
  const again = await start(t, profile);
  await until("the greedy update on disk", () => hasOnDisk(profile, signed.id, signed.greedy.version), 30);
  await sleep(1500);
  screenshot("0-greedy-update");
  const blocked = await again.open(`chrome-extension://${signed.id}/popup.html`);
  assert.equal(await blocked.run("typeof globalThis.chrome?.runtime?.getManifest"), "undefined", "an update that asks for more is turned off");
  await again.close();
  const reasons = disabledBecause(profile, signed.id);
  console.log(JSON.stringify({ reasons }));
  assert.ok(reasons.some((reason) => reason & MORE_PERMISSIONS), "and the reason is the permission");
});

test("a connected person keeps the server, the login and the permission after the update", async (t) => {
  const profile = newProfile();
  t.after(() => dropProfile(profile));
  const first = await install(t, profile, signed.published);
  await saidIn(await first.chrome.open(`${TEAM}${CONNECT}`), "connected");
  const kept = await keptIn(first.popup);
  assert.equal(kept.aveia.baseUrl, TEAM);
  await sleep(500);
  await first.popup.shoot(shotAt("popup-published"), POPUP);
  await first.chrome.close();

  world.calls.length = 0;
  const { chrome, popup } = await install(t, profile, signed.next);
  assert.deepEqual(disabledBecause(profile, signed.id), [], "the update stays on");
  assert.deepEqual((await keptIn(popup)).aveia, kept.aveia);
  const { aveia } = await until("the account", async () => { const state = await stateOf(popup); return state.aveia.available && state; });
  assert.equal(aveia.baseUrl, TEAM);
  assert.equal(aveia.access, true);
  assert.equal(aveia.email, "lia.moreira@northwind.example");
  await popup.shoot(shotAt("popup-updated"), POPUP);
  console.log(JSON.stringify(await popup.run("chrome.permissions.getAll()")));
  assert.equal(await popup.run(`chrome.permissions.contains({ origins: ["${TEAM}/*"] })`), true);
  assert.deepEqual(await popup.run(`chrome.scripting.getRegisteredContentScripts().then((all) => all.flatMap((one) => one.matches))`), [`${TEAM}/*`]);
  await saidIn(await chrome.open(`${TEAM}${CONNECT}`), "connected");

  world.recording = true;
  await chrome.open("https://meet.google.com/abc-defg-hij");
  const heard = await until("a name to reach the server", () => world.to(TEAM).find((call) => call.path === "/api/ext/speakers" && call.body.turns.length > 0), 30);
  assert.equal(heard.body.turns[0].speaker, "Caio Tavares");
  assert.equal(world.to(STRANGER).length, 0);
  world.recording = false;
  await chrome.close();
});

test("a person who installed it and never signed in keeps the server after the update", async (t) => {
  const profile = newProfile();
  t.after(() => dropProfile(profile));
  const first = await install(t, profile, signed.published);
  assert.deepEqual(await keptIn(first.popup), {});
  await first.chrome.close();
  const { chrome, popup } = await install(t, profile, signed.next);
  await until("the server to be adopted", async () => (await keptIn(popup)).server === TEAM);
  await saidIn(await chrome.open(`${TEAM}${CONNECT}`), "connected");
  await chrome.close();
});

test("a new person types the server, allows only it, connects, and moves to another later", async (t) => {
  const profile = newProfile();
  t.after(() => dropProfile(profile));
  world.calls.length = 0;
  const { chrome, popup } = await install(t, profile, signed.next);
  const options = await chrome.find(`chrome-extension://${signed.id}/options.html`);
  assert.deepEqual((await popup.run("chrome.permissions.getAll()")).origins, ["https://meet.google.com/*"]);
  await titleOf(await chrome.open(`${TEAM}${CONNECT}`), "Connect");
  await options.send("Page.bringToFront");

  const choose = async (typed, answer, name) => {
    await options.type("#server", typed);
    await options.click("#server-use");
    await answerPrompt(answer, name);
  };
  const said = (text) => until(`the options to say ${text}`, async () => (await options.run(`document.querySelector("#server-said").textContent`)).includes(text));

  await options.type("#server", "http://zumzum.example");
  await options.click("#server-use");
  await said("https");
  await options.shoot(shotAt("options-invalid"));
  await choose("notes.northwind.example", "deny", "1-deny");
  await said("did not allow");
  assert.equal(world.to(OTHER).filter((call) => call.path.startsWith("/api")).length, 0, "nothing is sent before the permission");
  await choose("shop.example", "allow", "2-stranger");
  await said("There is no ZumZum at shop.example");
  assert.ok(world.to(STRANGER).every((call) => call.token === ""));
  assert.deepEqual((await popup.run("chrome.permissions.getAll()")).origins, ["https://meet.google.com/*"], "the permission is given back");

  await choose("notes.northwind.example", "allow", "3-allow");
  await said("notes.northwind.example");
  await until("the server to be kept", async () => (await keptIn(popup)).server === OTHER);
  await saidIn(await chrome.open(`${OTHER}${CONNECT}`), "connected");
  await until("the account", async () => (await stateOf(popup)).aveia.available);
  await options.send("Page.bringToFront");
  await sleep(500);
  await options.shoot(shotAt("options-connected"));

  await chrome.open("https://meet.google.com/abc-defg-hij");
  const idle = await until("two questions without a recording", () => { const asked = world.to(OTHER).filter((call) => call.path === "/api/ext/speakers"); return asked.length >= 2 && asked; }, 30);
  assert.ok(idle.every((call) => call.body.turns.length === 0 && call.body.captions.length === 0), "no name leaves the call while nothing records");
  world.recording = true;
  const heard = await until("a name to reach the server", () => world.to(OTHER).find((call) => call.path === "/api/ext/speakers" && call.body.turns.length > 0), 30);
  assert.equal(heard.body.turns[0].speaker, "Caio Tavares");
  assert.equal(heard.token, "token-of-notes.northwind.example");
  world.recording = false;

  await options.send("Page.bringToFront");
  await choose("zumzum.example", "allow", "4-change");
  await until("the new server", async () => (await keptIn(popup)).server === TEAM);
  assert.equal((await keptIn(popup)).aveia.token, "");
  assert.deepEqual((await popup.run("chrome.permissions.getAll()")).origins.sort(), ["https://meet.google.com/*", `${TEAM}/*`]);
  await titleOf(await chrome.open(`${OTHER}${CONNECT}`), "Connect");
  await saidIn(await chrome.open(`${TEAM}${CONNECT}`), "connected");
  assert.equal(world.to(TEAM).some((call) => call.token === "token-of-notes.northwind.example"), false, "a token never goes to another server");
  await chrome.close();
});
