import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADDON_ID_MARK, AVEIA_MARK, EXTENSION_FILES as CAPTION_FILES, SOURCE, addonIdOf, aveiaOriginOf, isAddonId, pack, pointAtAveia } from "../pack.mjs";

const EXT = SOURCE;
const load = createRequire(import.meta.url);
const { createRouter } = load(join(EXT, "destinations.js"));
const meet = load(join(EXT, "meet-page.js"));
const { createTurns, GAP_MS, BUFFER_MS } = load(join(EXT, "speaker-turns.js"));
const meetCaptions = load(join(EXT, "meet-captions.js"));
const AVEIA = "https://aveia.example";
const unbuilt = load(join(EXT, "aveia-origin.js"));
const origins = unbuilt.at(AVEIA);
const { originOf } = origins;
const { listen, readHandoff } = load(join(EXT, "aveia-connect.js"));

const TOKEN = "dev_token_0123456789abcdef";

function shelf(first = {}) {
  const held = { ...first };
  return { held, get: async (key) => (key in held ? { [key]: held[key] } : {}), set: async (items) => { Object.assign(held, JSON.parse(JSON.stringify(items))); } };
}

function fakeAveia({ email = "lia.moreira@aveia.example" } = {}) {
  const net = { calls: [], down: false, status: 200, recording: false, meetingId: "m1", turns: new Map() };
  net.fetch = async (url, init) => {
    const call = { url, method: init.method, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null };
    net.calls.push(call);
    if (net.down) throw new TypeError("Failed to fetch");
    if (net.status !== 200) return { status: net.status, json: async () => ({}) };
    if (url.endsWith("/api/ext/me")) return { status: 200, json: async () => ({ email, name: "Lia Moreira" }) };
    if (url.endsWith("/api/ext/preferences")) return net.consent ? { status: 200, json: async () => ({ consent: net.consent }) } : { status: 404, json: async () => ({}) };
    if (net.recording) for (const turn of call.body.turns) net.turns.set(turn.key, turn);
    return { status: 200, json: async () => (net.recording ? { recording: true, meetingId: net.meetingId, startedAt: 1000, now: 5000, kept: call.body.turns.length } : { recording: false, meetingId: null, startedAt: null, now: 5000, kept: 0 }) };
  };
  net.posts = () => net.calls.filter((call) => call.url.endsWith("/api/ext/speakers"));
  return net;
}

function bench({ connected = true, places = origins, kept = {}, slept = {} } = {}) {
  const clock = { at: 5000 };
  const storage = shelf({ ...(connected ? { aveia: { baseUrl: AVEIA, token: TOKEN, email: "lia.moreira@aveia.example" } } : {}), ...kept });
  const memory = shelf(slept);
  const net = fakeAveia();
  const wake = () => createRouter({ origins: places, fetch: net.fetch, storage, memory, now: () => clock.at, defer: () => 0, undefer: () => {} });
  const router = wake();
  const turn = (n, speaker = "Caio Tavares") => ({ key: `abcd-${n}`, speaker, from: clock.at - 3000, to: clock.at });
  const beat = (turns = [], more = {}) => router.speakers({ room: "abc-defg-hij", inCall: true, turns, ...more });
  return { clock, storage, memory, net, router, wake, turn, beat };
}

test("while the person is in a call, only the names and times of who spoke go to aveia, and only while aveia records", async () => {
  const b = bench();
  const idle = await b.beat([b.turn(1)]);
  assert.equal(idle.recording, false);
  assert.equal(b.net.turns.size, 0, "aveia keeps nothing when nobody records");
  assert.deepEqual(Object.keys(b.net.posts()[0].body).sort(), ["captions", "room", "turns"]);
  b.net.recording = true;
  const live = await b.beat([b.turn(1), b.turn(2, "Nadia Kessler")]);
  assert.equal(live.recording, true);
  assert.equal(live.meetingId, "m1");
  assert.deepEqual([...b.net.turns.values()].map((turn) => Object.keys(turn).sort().join()), ["from,key,speaker,to", "from,key,speaker,to"], "a name, a start and an end, nothing else");
  assert.equal(b.net.posts().at(-1).body.room, "abc-defg-hij");

  const before = b.net.calls.length;
  await b.beat([], { inCall: false });
  await b.beat([], { left: true });
  assert.equal(b.net.calls.length, before, "outside a call with nothing to tell, aveia is not asked");
  await b.beat([b.turn(3)], { gone: true });
  assert.equal(b.net.turns.has("abcd-3"), true, "what was said before the page went away still goes");
});

test("without an account, or with aveia down, nothing is lost and the page is told to hold on", async () => {
  const alone = bench({ connected: false });
  const said = await alone.beat([alone.turn(1)]);
  assert.equal(said.recording, false);
  assert.equal(said.unknown, true);
  assert.equal(alone.net.calls.length, 0, "without a token nothing is asked of aveia");

  const b = bench();
  b.net.down = true;
  const away = await b.beat([b.turn(1)]);
  assert.equal(away.unknown, true, "the page keeps the turns when aveia did not answer");
  assert.equal(away.aveia.error, "offline");
  b.net.down = false;
  b.net.recording = true;
  const back = await b.beat([b.turn(1)]);
  assert.equal(back.unknown, undefined);
  assert.equal(back.aveia.error, "");
});

test("a 401 from aveia disconnects it and nothing more is sent until the person connects again", async () => {
  const b = bench();
  b.net.recording = true;
  await b.beat([b.turn(1)]);
  b.net.status = 401;
  const refused = await b.beat([b.turn(2)]);
  assert.equal(refused.aveia.available, false);
  assert.equal(refused.aveia.expired, true);
  assert.equal(b.storage.held.aveia.token, "", "a token that was refused is thrown away");
  const before = b.net.calls.length;
  await b.beat([b.turn(3)]);
  await b.router.look({ refresh: true });
  assert.equal(b.net.calls.length, before, "not one more request");
  b.net.status = 200;
  await b.storage.set({ aveia: { baseUrl: AVEIA, token: `${TOKEN}_new`, email: "lia.moreira@aveia.example" } });
  assert.equal((await b.router.accountChanged()).aveia.available, true);
  await b.beat([b.turn(4)]);
  assert.equal(b.net.posts().at(-1).auth, `Bearer ${TOKEN}_new`);
});

test("the consent notice is offered once per recording, and only when the person turned it on", async () => {
  const off = bench();
  off.net.recording = true;
  off.net.consent = { message: "Estou gravando no ZumZum.", autoPostMeet: false };
  assert.equal((await off.beat([])).consent, undefined, "switched off, nothing is offered");

  const b = bench();
  b.net.recording = true;
  b.net.consent = { message: "Estou gravando no ZumZum.", autoPostMeet: true };
  assert.deepEqual((await b.beat([])).consent, { meetingId: "m1", message: "Estou gravando no ZumZum." });
  assert.deepEqual((await b.beat([])).consent, { meetingId: "m1", message: "Estou gravando no ZumZum." }, "offered until the page says it posted");
  assert.equal(b.net.calls.filter((call) => call.url.endsWith("/api/ext/preferences")).length, 1, "asked once per meeting");
  await b.router.consentPosted("m1");
  assert.equal((await b.beat([])).consent, undefined);
  assert.equal((await b.wake().speakers({ room: "abc-defg-hij", inCall: true, turns: [] })).consent, undefined, "a background that slept remembers it was posted");
  b.net.meetingId = "m2";
  assert.deepEqual((await b.beat([])).consent, { meetingId: "m2", message: "Estou gravando no ZumZum." }, "the next recording asks again");
  assert.equal((await b.beat([], { inCall: false, turns: [b.turn(9)] })).consent, undefined, "never outside the call");
});

test("a turn opens when the tile shows the person speaking, survives a short pause and closes after it", () => {
  const clock = { at: 1000 };
  const turns = createTurns({ now: () => clock.at, session: "s" });
  const caio = (speaking, more = {}) => ({ id: "p1", name: "Caio Tavares", self: false, speaking, ...more });
  turns.observe([caio(true), { id: "p0", name: "Lia Moreira", self: true, speaking: true }]);
  assert.deepEqual(turns.pending(), [], "a turn shorter than a blink is not told yet");
  clock.at += 400; turns.observe([caio(true)]);
  clock.at += 400; turns.observe([caio(false)]);
  clock.at += 300; turns.observe([caio(true)]);
  assert.deepEqual(turns.pending(), [{ key: "s-1", speaker: "Caio Tavares", participant: "p1", from: 1000, to: clock.at }], "the pause between words stays inside the turn, and the person recording never shows");
  clock.at += GAP_MS + 100; turns.observe([caio(false)]);
  clock.at += 400; turns.observe([caio(true)]);
  clock.at += 400; turns.observe([caio(true)]);
  assert.deepEqual(turns.pending().map((turn) => turn.key), ["s-1", "s-2"], "a long silence ends the turn");
  const sent = turns.pending();
  turns.settle(sent);
  assert.deepEqual(turns.pending().map((turn) => turn.key), ["s-2"], "a closed turn that got there is dropped, the open one is told again as it grows");
  clock.at += 400; turns.observe([caio(true, { name: "Caio T." })]);
  clock.at += 400; turns.observe([caio(true, { name: "Caio T." })]);
  assert.equal(turns.pending().at(-1).speaker, "Caio T.", "a new name is a new turn");
  turns.closeAll();
  clock.at += BUFFER_MS + 1000;
  turns.forget();
  assert.deepEqual(turns.pending(), [], "without a recording, what is older than two minutes is forgotten");
  turns.observe([{ id: "", name: "x", speaking: true }, { id: "p9", name: "", speaking: true }]);
  assert.equal(turns.size, 0, "a tile with no id or no name is not a person");
});

class FakeNode {
  constructor(tag, attrs = {}, kids = []) {
    this.nodeType = tag === "#text" ? 3 : 1;
    this.tagName = tag.toUpperCase();
    this.attrs = { ...attrs };
    this.childNodes = [];
    this.parentElement = null;
    this.nodeValue = "";
    this.heard = {};
    this.clicks = 0;
    for (const kid of kids) this.add(kid);
  }
  add(kid) {
    const node = typeof kid === "string" ? Object.assign(new FakeNode("#text"), { nodeValue: kid }) : kid;
    node.parentElement = this;
    this.childNodes.push(node);
    return node;
  }
  empty() { this.childNodes = []; }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
  contains(other) { for (let at = other; at; at = at.parentElement) if (at === this) return true; return false; }
  on(kind, fn) { this.heard[kind] = fn; return this; }
  dispatchEvent(event) { for (let at = this; at; at = at.parentElement) if (at.heard[event.type]) at.heard[event.type](event); return true; }
  click() { this.clicks += 1; this.dispatchEvent({ type: "click" }); }
  matches(selector) {
    return selector.split(",").some((one) => {
      const found = /^([a-z]*)(?:\.([A-Za-z0-9_-]+))?(?:\[([a-z-]+)(?:="([^"]*)")?\])?$/.exec(one.trim());
      if (!found || this.nodeType !== 1) return false;
      const [, tag, cls, name, value] = found;
      if (tag && this.tagName !== tag.toUpperCase()) return false;
      if (cls && !String(this.attrs.class || "").split(/\s+/).includes(cls)) return false;
      if (name && !(name in this.attrs)) return false;
      return value === undefined || this.attrs[name] === value;
    });
  }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((kid) => kid.textContent).join(""); }
  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => { for (const kid of node.childNodes) { if (kid.matches(selector)) found.push(kid); walk(kid); } };
    walk(this);
    return found;
  }
}

const el = (tag, attrs, kids) => new FakeNode(tag, attrs, kids);


function fakeCall({ speaking = [], self = "p0", left = false } = {}) {
  const tile = (id, name) => el("div", { "data-participant-id": id }, [
    el("div", {}, [el("span", { class: "notranslate" }, [name])]),
    ...(speaking.includes(id) ? [el("div", { class: "kssMZb" })] : []),
    ...(id === self ? [el("div", { class: "aGWPv" })] : []),
  ]);
  const body = el("body", {}, [
    tile("p0", "Lia Moreira"),
    tile("p1", "Caio Tavares"),
    tile("p2", "Nadia Kessler"),
    el("div", { "data-participant-id": "p1" }, [el("span", { class: "notranslate" }, ["Caio Tavares"])]),
    el("button", { "aria-label": left ? "Participar novamente" : "Sair da chamada" }),
  ]);
  return { querySelectorAll: (selector) => body.querySelectorAll(selector) };
}

test("the call's page says who is speaking, by tile, and which tile is the person recording", () => {
  const call = fakeCall({ speaking: ["p1", "p0"] });
  assert.deepEqual(meet.readSpeakers(call), [
    { id: "p0", name: "Lia Moreira", self: true, speaking: true },
    { id: "p1", name: "Caio Tavares", self: false, speaking: true },
    { id: "p2", name: "Nadia Kessler", self: false, speaking: false },
  ], "the same person in two places is one person");
  assert.equal(meet.inCall(call), true);
  assert.equal(meet.leftCall(call), false);
  const gone = fakeCall({ left: true });
  assert.equal(meet.leftCall(gone), true, "the page after leaving offers to join again");
  assert.equal(meet.inCall(gone), false);
  const lobby = { querySelectorAll: (selector) => el("body", {}, [el("button", { "aria-label": "Participar agora" })]).querySelectorAll(selector) };
  assert.equal(meet.inCall(lobby), false, "waiting to be let in is not being in the call");
  for (const label of ["Leave call", "Sair da chamada", "Salir de la llamada"]) assert.equal(meet.inCall({ querySelectorAll: (selector) => el("body", {}, [el("button", { "aria-label": label })]).querySelectorAll(selector) }), true, label);
  const tagged = { querySelectorAll: (selector) => el("body", {}, [el("div", { "data-participant-id": "p7" }, [el("span", { class: "notranslate" }, ["Lia Moreira (Você)"])])]).querySelectorAll(selector) };
  assert.deepEqual(meet.readSpeakers(tagged), [{ id: "p7", name: "Lia Moreira", self: true, speaking: false }]);
});

test("the call's page is known by the old address and by the one under /meet/", () => {
  for (const [path, room] of [["/abc-defg-hij", "abc-defg-hij"], ["/meet/ydd-ptjg-qjf", "ydd-ptjg-qjf"], ["/MEET/ABC-defg-hij/", "abc-defg-hij"], ["/new", ""]]) assert.equal(meet.roomOf(path), room, path);
  for (const path of ["/abc-defg-hij", "/meet/ydd-ptjg-qjf", "/MEET/abc-defg-hij", "/abc-defg-hij/"]) assert.equal(meet.onCallPage(path), true, path);
  for (const path of ["/", "/landing", "/meet/", "/new", "/lookup/abc", "", undefined]) assert.equal(meet.onCallPage(path), false, String(path));
});

test("only the caption reader touches the call, and only to turn captions on hidden; nothing records audio", () => {
  const content = readFileSync(join(EXT, "content.js"), "utf8");
  for (const file of ["content.js", "meet-page.js", "speaker-turns.js", "meet-chat-feed.js"]) {
    const text = readFileSync(join(EXT, file), "utf8");
    assert.doesNotMatch(text, /\.style\b|setProperty|classList\.(add|remove|toggle)|attachShadow|appendChild|append\(|insertAdjacent|innerHTML|\.click\(\)|getUserMedia|tabCapture|captureStream/, `${file} only reads meet`);
  }
  const captionReader = readFileSync(join(EXT, "meet-captions.js"), "utf8");
  assert.doesNotMatch(captionReader, /\.style\b|setProperty|classList|attachShadow|insertAdjacent|innerHTML|getUserMedia|tabCapture|captureStream|fetch\(|storage\./, "the caption reader only adds one style and presses the captions button");
  assert.equal((captionReader.match(/\.click\(\)/g) || []).length, 2, "it presses only the turn on and turn off buttons");
  assert.doesNotMatch(content, /token|storage\./, "the call's page side knows nothing about the token");
  for (const file of ["background.js", "destinations.js", "aveia-connect.js", "content.js", "meet-page.js", "meet-captions.js", "speaker-turns.js", "meet-chat-feed.js", "popup.js", "popup.html", "manifest.chrome.json", "manifest.firefox.json"]) {
    const text = readFileSync(join(EXT, file), "utf8");
    assert.doesNotMatch(text, /console\./, `${file} writes nothing to the log`);
    assert.doesNotMatch(text, /nativeMessaging|connectNative/, `${file} speaks to nothing on the computer`);
  }
});

test("the two manifests ask for the least they need and name files that are there", () => {
  const chrome = JSON.parse(readFileSync(join(EXT, "manifest.chrome.json"), "utf8"));
  const firefox = JSON.parse(readFileSync(join(EXT, "manifest.firefox.json"), "utf8"));
  for (const manifest of [chrome, firefox]) {
    assert.equal(manifest.name, "ZumZum");
    assert.equal(manifest.version, "4.5.1");
    assert.equal(manifest.description, "Dá nome a quem fala nas reuniões do Google Meet que o ZumZum grava.");
    assert.equal(JSON.stringify(manifest).includes("nativeMessaging"), false);
    assert.equal(manifest.permissions.includes("tabs"), false);
    assert.deepEqual(Object.keys(manifest.icons), ["16", "32", "48", "128"]);
    const named = [...Object.values(manifest.icons), ...manifest.content_scripts.flatMap((one) => one.js), ...(manifest.background.scripts || [manifest.background.service_worker]), (manifest.action || manifest.browser_action).default_popup];
    for (const file of named) assert.ok(existsSync(join(EXT, file)), file);
    for (const file of named.filter((name) => name.endsWith(".js"))) assert.ok(CAPTION_FILES.includes(file), `${file} goes in the package`);
    assert.equal(manifest.homepage_url, AVEIA_MARK);
    assert.deepEqual(manifest.content_scripts.map((one) => one.matches), [["https://meet.google.com/*"], [`${AVEIA_MARK}/*`]]);
    assert.deepEqual(manifest.content_scripts[0].js, ["meet-page.js", "speaker-turns.js", "meet-chat.js", "meet-chat-feed.js", "meet-captions.js", "content.js"]);
  }
  assert.deepEqual(chrome.permissions, ["storage"]);
  assert.equal("key" in chrome, false);
  assert.deepEqual(chrome.host_permissions, ["https://meet.google.com/*", `${AVEIA_MARK}/*`]);
  assert.deepEqual(chrome.optional_host_permissions, ["http://localhost/*", "http://127.0.0.1/*"]);
  assert.deepEqual(firefox.permissions, ["storage", "https://meet.google.com/*", `${AVEIA_MARK}/*`]);
  assert.deepEqual(firefox.background.scripts, ["aveia-origin.js", "destinations.js", "background.js"]);
  assert.equal(firefox.browser_specific_settings.gecko.id, ADDON_ID_MARK);
  assert.equal(firefox.browser_specific_settings.gecko.update_url, `${AVEIA_MARK}/extensao/firefox-updates.json`);
  assert.match(readFileSync(join(EXT, "background.js"), "utf8"), /importScripts\("aveia-origin\.js", "destinations\.js"\)/);
});

test("an extension with no aveia address speaks to no one", async () => {
  const b = bench({ connected: false, places: unbuilt });
  const idle = await b.router.look({ refresh: true });
  assert.equal(idle.aveia.configured, false);
  assert.equal(idle.aveia.connectUrl, "");
  await b.beat([b.turn(1)]);
  assert.equal(b.net.calls.length, 0);
  const stale = bench({ connected: true, places: unbuilt });
  await stale.beat([stale.turn(1)]);
  assert.equal(stale.net.calls.length, 0, "an account stored for an address this build does not know is not used");
  const local = bench({ connected: false, places: unbuilt });
  await local.storage.set({ aveia: { baseUrl: "http://localhost:3000", token: TOKEN } });
  const dev = await local.router.accountChanged();
  assert.equal(dev.aveia.connectUrl, "http://localhost:3000/conectar-extensao");
  assert.ok(local.net.calls.every((call) => call.url.startsWith("http://localhost:3000/")));
  const popup = readFileSync(join(EXT, "popup.js"), "utf8");
  assert.match(popup, /aveia\.configured === false \? SAY\.aveiaOff/);
  assert.match(popup, /howSay: "Grave a reunião pelo app do ZumZum no computador ou pela Nova gravação do site\./);
});

test("aveia is only ever spoken to at its own address or a local one", async () => {
  assert.equal(originOf("https://aveia.example/conectar-extensao"), "https://aveia.example");
  assert.equal(originOf("http://localhost:3000/x"), "http://localhost:3000");
  assert.equal(originOf("http://127.0.0.1:8080"), "http://127.0.0.1:8080");
  for (const bad of ["https://aveia.example.evil.com", "http://aveia.example", "https://localhost:3000", "https://evil.com", "http://user:pw@localhost:3000", "javascript:alert(1)", "", null]) assert.equal(originOf(bad), "", String(bad));
  const b = bench();
  await b.storage.set({ aveia: { baseUrl: "https://evil.example", token: TOKEN } });
  await b.router.accountChanged();
  await b.beat([b.turn(1)]);
  assert.ok(b.net.calls.length > 0);
  assert.ok(b.net.calls.every((call) => call.url.startsWith("https://aveia.example/")), "a strange address stored falls back to the real one");
});

function fakePage(origin) {
  const page = { location: { origin }, posted: [], heard: [] };
  page.addEventListener = (kind, fn) => page.heard.push([kind, fn]);
  page.postMessage = (data, to) => page.posted.push([data, to]);
  return page;
}

test("the page hears that the extension is here even when its own script runs after the first announce", () => {
  const ready = [{ type: "aveia-extension-ready" }, "https://aveia.example"];
  const page = fakePage("https://aveia.example");
  const later = [];
  page.document = { readyState: "loading", addEventListener: (kind, fn) => later.push([kind, fn]) };
  listen({ page, storage: shelf(), originOf });
  assert.deepEqual(page.posted, [ready], "once right away, for a page that is already listening");
  assert.deepEqual(later.map(([kind]) => kind), ["DOMContentLoaded"]);
  later[0][1]();
  assert.deepEqual(page.posted, [ready, ready], "and again when the page's own scripts have run");
  const loaded = page.heard.find(([kind]) => kind === "load");
  loaded[1]();
  assert.equal(page.posted.length, 3, "and once more when everything has loaded");

  const parsed = fakePage("https://aveia.example");
  parsed.document = { readyState: "interactive", addEventListener: () => assert.fail("the document was already parsed") };
  listen({ page: parsed, storage: shelf(), originOf });
  assert.deepEqual(parsed.heard.map(([kind]) => kind), ["message", "load"]);

  const done = fakePage("https://aveia.example");
  done.document = { readyState: "complete", addEventListener: () => assert.fail("the document was already loaded") };
  listen({ page: done, storage: shelf(), originOf });
  assert.deepEqual(done.heard.map(([kind]) => kind), ["message"]);
  assert.deepEqual(done.posted, [ready]);
});

test("the token is taken only from aveia's own page, and the page is told it arrived", async () => {
  const page = fakePage("https://aveia.example");
  const storage = shelf();
  const heard = listen({ page, storage, originOf, now: () => 42 });
  assert.deepEqual(page.posted, [[{ type: "aveia-extension-ready" }, "https://aveia.example"]]);
  assert.equal(page.heard[0][0], "message");
  const handoff = { type: "aveia-extension-token", token: TOKEN, email: "lia.moreira@aveia.example", baseUrl: "https://aveia.example" };
  assert.equal(await heard({ source: page, origin: "https://evil.example", data: handoff }), false, "another origin");
  assert.equal(await heard({ source: {}, origin: "https://aveia.example", data: handoff }), false, "a frame inside the page");
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: { ...handoff, baseUrl: "https://evil.example" } }), false, "a token that asks to be sent somewhere else");
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: { ...handoff, token: "short" } }), false);
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: { ...handoff, type: "something-else" } }), false);
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: "aveia-extension-token" }), false);
  assert.deepEqual(storage.held, {});
  assert.equal(page.posted.length, 1);
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: handoff }), true);
  assert.deepEqual(storage.held.aveia, { baseUrl: "https://aveia.example", token: TOKEN, email: "lia.moreira@aveia.example", connectedAt: 42 });
  assert.deepEqual(page.posted[1], [{ type: "aveia-extension-connected" }, "https://aveia.example"]);
  assert.equal(JSON.stringify(page.posted).includes(TOKEN), false, "the token is never echoed back");

  assert.equal(listen({ page: fakePage("https://meet.google.com"), storage, originOf }), null, "on any other site it does not even listen");
  const local = fakePage("http://localhost:3000");
  assert.deepEqual(readHandoff({ source: local, origin: "http://localhost:3000", data: { type: "aveia-extension-token", token: TOKEN } }, local, originOf), { baseUrl: "http://localhost:3000", token: TOKEN, email: "" });
  assert.equal(readHandoff({ source: local, origin: "http://localhost:3000", data: { ...handoff } }, local, originOf), null, "a local page cannot hand a token for the real address");
});

const everyFile = (dir) => readdirSync(dir, { withFileTypes: true, recursive: true }).filter((one) => one.isFile()).map((one) => join(one.parentPath, one.name));

test("the code names no address: a mark stands where aveia's goes, and an unbuilt copy has no aveia at all", () => {
  assert.equal(AVEIA_MARK, "__AVEIA_ORIGIN__");
  assert.match(readFileSync(join(EXT, "aveia-origin.js"), "utf8"), /const BUILT_FOR = "__AVEIA_ORIGIN__";/);
  for (const file of CAPTION_FILES.filter((name) => name !== "aveia-origin.js")) assert.equal(readFileSync(join(EXT, file), "utf8").includes(AVEIA_MARK), false, file);
  assert.equal(unbuilt.DEFAULT_BASE, "");
  assert.equal(unbuilt.originOf(AVEIA), "");
  assert.equal(unbuilt.originOf("https://__aveia_origin__"), "");
  assert.equal(unbuilt.originOf("http://localhost:3000/x"), "http://localhost:3000");
  assert.equal(origins.DEFAULT_BASE, AVEIA);
  assert.equal(aveiaOriginOf("https://aveia.example/"), AVEIA);
  assert.equal(aveiaOriginOf(" https://aveia.example/conectar-extensao "), AVEIA);
  for (const bad of ["http://aveia.example", "aveia.example", "https://user:pw@aveia.example", "javascript:alert(1)", "", null, undefined]) assert.equal(aveiaOriginOf(bad), "", String(bad));
  assert.equal(pointAtAveia(`a ${AVEIA_MARK}/* b ${AVEIA_MARK}`, "https://aveia.example/"), `a ${AVEIA}/* b ${AVEIA}`);
  assert.equal(pointAtAveia(`"${AVEIA_MARK}"`, "http://aveia.example"), '""', "an address that is not https is no address");
  assert.equal(ADDON_ID_MARK, "__AVEIA_ADDON_ID__");
  assert.equal(addonIdOf("https://aveia.example/"), "aveia@aveia.example");
  assert.equal(addonIdOf("http://aveia.example"), "");
  assert.equal(pointAtAveia(`id ${ADDON_ID_MARK}`, "https://aveia.example"), "id aveia@aveia.example");
  assert.equal(addonIdOf("https://aveia.example/", "meet-captions@northwind.example"), "meet-captions@northwind.example");
  assert.equal(addonIdOf("http://aveia.example", "meet-captions@northwind.example"), "");
  assert.equal(pointAtAveia(`id ${ADDON_ID_MARK}`, "https://aveia.example", "meet-captions@northwind.example"), "id meet-captions@northwind.example");
  for (const good of ["meet-captions@northwind.example", "aveia@aveia.example", "{12345678-1234-1234-1234-123456789abc}"]) assert.equal(isAddonId(good), true, good);
  for (const bad of ["", "sem-arroba", 'a"b@c.d', "a@b/c", "{nao-e-guid}"]) assert.equal(isAddonId(bad), false, bad);
  assert.match(readFileSync(join(EXT, "manifest.firefox.json"), "utf8"), /"id": "__AVEIA_ADDON_ID__"/);
});

const canUnzip = spawnSync("unzip", ["-v"], { stdio: "ignore" }).status === 0;
const inZip = (zip, file) => execFileSync("unzip", ["-p", zip, file], { encoding: "utf8", maxBuffer: 1 << 24 });
const namesIn = (zip) => execFileSync("unzip", ["-Z1", zip], { encoding: "utf8" }).split("\n").filter((name) => name && !name.endsWith("/")).sort();

test("the packages are built with the address handed in, without the mark and without chrome's key", { skip: !canUnzip && "unzip is not on this machine" }, () => {
  const out = mkdtempSync(join(tmpdir(), "aveia-pack-"));
  try {
    const done = pack({ address: "https://aveia.example/", out, env: {} });
    assert.equal(done.ok, true, done.error);
    assert.equal(done.aveia, AVEIA);
    assert.equal(done.addonId, "aveia@aveia.example");
    assert.equal(done.version, "4.5.1");
    assert.deepEqual(readdirSync(out).sort(), ["aveia-chrome.zip", "aveia-firefox.xpi", "firefox"]);
    assert.equal(execFileSync("unzip", ["-t", done.chrome], { encoding: "utf8" }).includes("No errors detected"), true, "the archive is one unzip accepts");
    const chrome = JSON.parse(inZip(done.chrome, "manifest.json"));
    const firefox = JSON.parse(inZip(done.firefox, "manifest.json"));
    assert.equal("key" in chrome, false, "the store refuses a manifest with a key");
    assert.equal(chrome.manifest_version, 3);
    assert.equal(firefox.manifest_version, 2);
    assert.deepEqual(chrome.host_permissions, ["https://meet.google.com/*", "https://aveia.example/*"]);
    assert.deepEqual(chrome.permissions, ["storage"]);
    assert.deepEqual(firefox.permissions, ["storage", "https://meet.google.com/*", "https://aveia.example/*"]);
    assert.equal(firefox.browser_specific_settings.gecko.id, "aveia@aveia.example");
    assert.equal(firefox.browser_specific_settings.gecko.update_url, "https://aveia.example/extensao/firefox-updates.json");
    assert.deepEqual(firefox, JSON.parse(readFileSync(join(done.firefoxDir, "manifest.json"), "utf8")));
    const expected = [...CAPTION_FILES, "manifest.json", ...readdirSync(join(EXT, "icons")).map((name) => `icons/${name}`), ...readdirSync(join(EXT, "fonts")).map((name) => `fonts/${name}`)].sort();
    for (const zip of [done.chrome, done.firefox]) {
      assert.deepEqual(namesIn(zip), expected, zip);
      assert.equal(JSON.parse(inZip(zip, "manifest.json")).homepage_url, AVEIA);
      assert.match(inZip(zip, "aveia-origin.js"), /const BUILT_FOR = "https:\/\/aveia\.example";/);
      for (const file of namesIn(zip)) {
        const text = execFileSync("unzip", ["-p", zip, file]);
        assert.equal(text.includes(AVEIA_MARK) || text.includes(ADDON_ID_MARK), false, `${zip}: ${file}`);
      }
    }
    assert.deepEqual(everyFile(done.firefoxDir).map((file) => file.slice(done.firefoxDir.length + 1)).sort(), expected);
    const png = execFileSync("unzip", ["-p", done.chrome, "icons/icon-128.png"]);
    assert.equal(png.subarray(1, 4).toString("ascii"), "PNG", "a binary file survives the archive");

    assert.equal(pack({ out, env: { AVEIA_PUBLIC_URL: "https://other.example" } }).aveia, "https://other.example", "with nothing asked, the app's public address says where");
    assert.equal(pack({ address: "https://asked.example", out, env: { AVEIA_PUBLIC_URL: "https://other.example" } }).aveia, "https://asked.example", "what is asked wins");
    const storeId = pack({ address: "https://aveia.example", out, env: { AMO_ADDON_ID: "meet-captions@northwind.example" } });
    assert.equal(storeId.addonId, "meet-captions@northwind.example", "the store's add-on ID comes from AMO_ADDON_ID");
    assert.equal(JSON.parse(inZip(storeId.firefox, "manifest.json")).browser_specific_settings.gecko.id, "meet-captions@northwind.example");
    assert.equal(pack({ address: "https://aveia.example", addonId: "asked@aveia.example", out, env: { AMO_ADDON_ID: "meet-captions@northwind.example" } }).addonId, "asked@aveia.example", "the asked add-on ID wins");
    assert.match(pack({ address: "https://aveia.example", addonId: 'x"y', out, env: {} }).error, /not a Firefox add-on ID/);
    assert.equal(pack({ env: { AVEIA_PUBLIC_URL: "https://other.example", DATA_DIR: join(out, "data") } }).chrome, join(out, "data", "extension", "aveia-chrome.zip"), "without --out the packages go where the app reads them");
  } finally { rmSync(out, { recursive: true, force: true }); }
});

test("a package is never built without an https address", () => {
  const out = mkdtempSync(join(tmpdir(), "aveia-pack-"));
  try {
    assert.match(pack({ out, env: {} }).error, /no ZumZum address/);
    assert.match(pack({ address: "http://aveia.example", out, env: {} }).error, /not an https address/);
    assert.match(pack({ out, env: { AVEIA_PUBLIC_URL: "http://localhost:3210" } }).error, /not an https address/);
    assert.deepEqual(readdirSync(out), []);
  } finally { rmSync(out, { recursive: true, force: true }); }
});


function fakeCaptionedCall({ on = false } = {}) {
  const clock = { at: 100_000 };
  const body = el("body", {}, []);
  const region = el("div", { jsname: "dsyhDe" }, [
    el("div", { class: "nMcdL" }, [el("div", { class: "NWpY1d" }, ["Nadia Kessler"]), el("div", { class: "ygicle" }, ["Bom dia, vamos começar"])]),
  ]);
  const button = el("button", { "aria-label": on ? "Desativar legendas" : "Ativar legendas" });
  const show = (shown) => {
    body.childNodes = body.childNodes.filter((kid) => kid !== region);
    if (shown) body.add(region);
    button.attrs["aria-label"] = shown ? "Desativar legendas" : "Ativar legendas";
  };
  button.on("click", () => show(!body.childNodes.includes(region)));
  body.add(button);
  if (on) body.add(region);
  const head = { kids: [], appendChild(node) { head.kids.push(node); node.remove = () => { head.kids = head.kids.filter((kid) => kid !== node); }; return node; } };
  const doc = {
    head,
    querySelectorAll: (selector) => body.querySelectorAll(selector),
    querySelector: (selector) => body.querySelector(selector),
    getElementById: (id) => head.kids.find((kid) => kid.id === id) || null,
    createElement: (tag) => ({ tagName: tag, id: "", textContent: "" }),
  };
  let saved = false;
  const remember = { get: () => saved, set: (value) => { saved = value; } };
  return { doc, button, region, head, clock, remember, saved: () => saved, show };
}

test("while the account records, the captions go on hidden, are read, and go off again after", () => {
  const call = fakeCaptionedCall();
  const shadow = meetCaptions.createShadow({ doc: call.doc, session: "s1", now: () => call.clock.at, remember: call.remember });
  shadow.tick({ wanted: false, inCall: true });
  assert.equal(call.button.clicks, 0, "nothing is pressed while nobody records");
  assert.equal(call.head.kids.length, 0);

  shadow.tick({ wanted: true, inCall: true });
  assert.equal(call.button.clicks, 1, "the captions are turned on");
  assert.equal(call.head.kids.length, 1, "and hidden before they show");
  assert.match(call.head.kids[0].textContent, /left: -10000px/);
  assert.equal(call.saved(), true, "the extension remembers it turned them on");

  shadow.tick({ wanted: true, inCall: true });
  assert.deepEqual(shadow.pending().map(({ speaker, text }) => ({ speaker, text })), [{ speaker: "Nadia Kessler", text: "Bom dia, vamos começar" }]);
  shadow.settle(shadow.pending());
  assert.deepEqual(shadow.pending(), []);

  shadow.tick({ wanted: false, inCall: true });
  assert.equal(call.button.clicks, 2, "the captions are turned off when the recording stops");
  assert.equal(call.head.kids.length, 1, "still hidden while Meet turns them off");
  shadow.tick({ wanted: false, inCall: true });
  assert.equal(call.head.kids.length, 0, "the page goes back to how it was");
  assert.equal(call.saved(), false);
});

test("captions the person turned on stay as they are", () => {
  const call = fakeCaptionedCall({ on: true });
  const shadow = meetCaptions.createShadow({ doc: call.doc, session: "s2", now: () => call.clock.at, remember: call.remember });
  shadow.tick({ wanted: true, inCall: true });
  assert.equal(call.button.clicks, 0);
  assert.equal(call.head.kids.length, 0, "not hidden");
  assert.equal(shadow.pending().length, 1, "but read");
  shadow.tick({ wanted: false, inCall: true });
  assert.equal(call.button.clicks, 0, "not turned off");
  assert.deepEqual(shadow.pending(), [], "and forgotten when nobody records");
});

test("captions the extension left on in an earlier call are hidden and turned off, unless the person turns them on again", () => {
  const call = fakeCaptionedCall({ on: true });
  call.remember.set(true);
  const shadow = meetCaptions.createShadow({ doc: call.doc, session: "s3", now: () => call.clock.at, remember: call.remember });
  assert.equal(call.head.kids.length, 1, "hidden from the start");
  shadow.tick({ wanted: false, inCall: true });
  assert.equal(call.button.clicks, 1, "turned off");
  call.show(true);
  call.clock.at += 4000;
  shadow.tick({ wanted: false, inCall: true });
  assert.equal(call.head.kids.length, 0, "the person turned them on again, so they show");
  assert.equal(call.saved(), false);
});

test("the caption lines go out with the speakers and the answer says whether to read them", async () => {
  const net = fakeAveia();
  net.recording = true;
  const readsCaptions = async (url, init) => {
    const answer = await net.fetch(url, init);
    if (!url.endsWith("/api/ext/speakers")) return answer;
    const said = await answer.json();
    return { status: answer.status, json: async () => ({ ...said, readCaptions: true }) };
  };
  const storage = shelf({ aveia: { baseUrl: AVEIA, token: TOKEN, email: "lia.moreira@aveia.example" } });
  const router = createRouter({ origins, fetch: readsCaptions, storage, memory: shelf(), now: () => 5000, defer: () => 0, undefer: () => {} });
  const said = await router.speakers({ room: "abc-defg-hij", inCall: true, turns: [], captions: [{ key: "s1-c1", speaker: "Nadia Kessler", text: "Bom dia", seenAt: 1 }] });
  assert.equal(said.readCaptions, true);
  assert.deepEqual(net.posts().at(-1).body.captions, [{ key: "s1-c1", speaker: "Nadia Kessler", text: "Bom dia", seenAt: 1 }]);
  net.recording = false;
  const idle = await router.speakers({ room: "abc-defg-hij", inCall: true, turns: [], captions: [] });
  assert.equal(idle.readCaptions, false, "nothing is read when nobody records");
});
