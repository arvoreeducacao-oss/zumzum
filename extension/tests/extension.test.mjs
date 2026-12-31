import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { ADDON_ID_MARK, AVEIA_MARK, EXTENSION_FILES as CAPTION_FILES, SOURCE, addonIdOf, aveiaOriginOf, isAddonId, pack, packForStore, pointAtAveia } from "../pack.mjs";

const EXT = SOURCE;
const load = createRequire(import.meta.url);
const { createRouter } = load(join(EXT, "destinations.js"));
const meet = load(join(EXT, "meet-page.js"));
const { createTurns, GAP_MS, BUFFER_MS } = load(join(EXT, "speaker-turns.js"));
const meetCaptions = load(join(EXT, "meet-captions.js"));
const AVEIA = "https://aveia.example";
const unbuilt = load(join(EXT, "aveia-origin.js"));
const origins = unbuilt.at(AVEIA);
const { originOf, patternOf } = origins;
const { listen, readHandoff } = load(join(EXT, "aveia-connect.js"));
const { createServers } = load(join(EXT, "servers.js"));

const TOKEN = "dev_token_0123456789abcdef";

function shelf(first = {}) {
  const held = { ...first };
  return { held, get: async (keys) => Object.fromEntries([keys].flat().filter((key) => key in held).map((key) => [key, held[key]])), set: async (items) => { Object.assign(held, JSON.parse(JSON.stringify(items))); } };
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

function bench({ connected = true, places = origins, kept = {}, slept = {}, canReach } = {}) {
  const clock = { at: 5000 };
  const storage = shelf({ ...(connected ? { aveia: { baseUrl: AVEIA, token: TOKEN, email: "lia.moreira@aveia.example" } } : {}), ...kept });
  const memory = shelf(slept);
  const net = fakeAveia();
  const wake = () => createRouter({ origins: places, canReach, fetch: net.fetch, storage, memory, now: () => clock.at, defer: () => 0, undefer: () => {} });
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
  for (const file of ["background.js", "servers.js", "options.js", "options.html", "texts.js", "destinations.js", "aveia-connect.js", "content.js", "meet-page.js", "meet-captions.js", "speaker-turns.js", "meet-chat-feed.js", "popup.js", "popup.html", "manifest.chrome.json", "manifest.firefox.json"]) {
    const text = readFileSync(join(EXT, file), "utf8");
    assert.doesNotMatch(text, /console\./, `${file} writes nothing to the log`);
    assert.doesNotMatch(text, /nativeMessaging|connectNative/, `${file} speaks to nothing on the computer`);
  }
});

test("the two manifests ask for the least they need and name files that are there", () => {
  const chrome = JSON.parse(readFileSync(join(EXT, "manifest.chrome.json"), "utf8"));
  const firefox = JSON.parse(readFileSync(join(EXT, "manifest.firefox.json"), "utf8"));
  const optional = ["https://*/*", "http://localhost/*", "http://127.0.0.1/*"];
  for (const manifest of [chrome, firefox]) {
    assert.equal(manifest.name, "__MSG_name__");
    assert.equal(manifest.version, "4.6.0");
    assert.equal(manifest.description, "__MSG_description__");
    assert.equal(manifest.default_locale, "en");
    assert.equal(JSON.stringify(manifest).includes("nativeMessaging"), false);
    assert.equal(manifest.permissions.includes("tabs"), false);
    assert.deepEqual(Object.keys(manifest.icons), ["16", "32", "48", "128"]);
    const named = [...Object.values(manifest.icons), ...manifest.content_scripts.flatMap((one) => one.js), ...(manifest.background.scripts || [manifest.background.service_worker]), (manifest.action || manifest.browser_action).default_popup, manifest.options_ui.page];
    for (const file of named) assert.ok(existsSync(join(EXT, file)), file);
    for (const file of named.filter((name) => name.endsWith(".js"))) assert.ok(CAPTION_FILES.includes(file), `${file} goes in the package`);
    assert.deepEqual(manifest.content_scripts.map((one) => one.matches), [["https://meet.google.com/*"]]);
    assert.deepEqual(manifest.content_scripts[0].js, ["meet-page.js", "speaker-turns.js", "meet-chat.js", "meet-chat-feed.js", "meet-captions.js", "content.js"]);
  }
  assert.deepEqual(chrome.permissions, ["storage", "scripting"]);
  assert.equal("key" in chrome, false);
  assert.deepEqual(chrome.host_permissions, ["https://meet.google.com/*", `${AVEIA_MARK}/*`]);
  assert.deepEqual(chrome.optional_host_permissions, optional);
  assert.deepEqual(firefox.permissions, ["storage", "scripting", "https://meet.google.com/*", `${AVEIA_MARK}/*`]);
  assert.deepEqual(firefox.optional_permissions, optional);
  assert.deepEqual(firefox.background.scripts, ["aveia-origin.js", "destinations.js", "servers.js", "background.js"]);
  assert.equal(firefox.browser_specific_settings.gecko.id, ADDON_ID_MARK);
  assert.equal(firefox.browser_specific_settings.gecko.update_url, `${AVEIA_MARK}/extensao/firefox-updates.json`);
  assert.match(readFileSync(join(EXT, "background.js"), "utf8"), /importScripts\("aveia-origin\.js", "destinations\.js", "servers\.js"\)/);
});

test("both languages say the same things, and every text on screen exists in both", () => {
  const texts = (locale) => JSON.parse(readFileSync(join(EXT, "_locales", locale, "messages.json"), "utf8"));
  const [en, pt] = [texts("en"), texts("pt_BR")];
  assert.deepEqual(Object.keys(en), Object.keys(pt));
  for (const name of Object.keys(en)) assert.deepEqual(en[name].placeholders, pt[name].placeholders, name);
  for (const said of [en, pt]) assert.ok(said.description.message.length <= 132, "the store cuts a longer summary");
  const screens = ["popup.html", "options.html", "popup.js", "options.js", "texts.js"].map((file) => readFileSync(join(EXT, file), "utf8")).join("\n");
  const used = [...screens.matchAll(/data-(?:text|placeholder)="([a-z_]+)"|\bsay\("([a-z_]+)"|"(server_[a-z_]+)"/g)].map(([, a, b, c]) => a || b || c);
  assert.ok(used.length > 20);
  for (const name of used) assert.ok(name in en, name);
});

test("an extension with no server speaks to no one", async () => {
  const b = bench({ connected: false, places: unbuilt });
  const idle = await b.router.look({ refresh: true });
  assert.equal(idle.aveia.configured, false);
  assert.equal(idle.aveia.connectUrl, "");
  await b.beat([b.turn(1)]);
  assert.equal(b.net.calls.length, 0);
});

test("who was connected before the server could be chosen stays connected to the same address", async () => {
  const b = bench({ connected: true, places: unbuilt });
  const before = await b.router.look({ refresh: true });
  assert.equal(before.aveia.available, true);
  assert.equal(before.aveia.baseUrl, AVEIA);
  await b.beat([b.turn(1)]);
  assert.equal(b.net.posts()[0].auth, `Bearer ${TOKEN}`);
  assert.ok(b.net.calls.every((call) => call.url.startsWith(`${AVEIA}/`)));
});

test("a token goes only to the server that gave it, and only while the browser allows that server", async () => {
  const moved = bench({ kept: { server: "https://other.example" } });
  const there = await moved.router.look({ refresh: true });
  assert.equal(there.aveia.baseUrl, "https://other.example");
  assert.equal(there.aveia.available, false);
  await moved.beat([moved.turn(1)]);
  assert.equal(moved.net.calls.length, 0, "the token of one server is never sent to another");

  let allowed = false;
  const blocked = bench({ canReach: async (origin) => allowed && origin === AVEIA });
  const said = await blocked.router.look({ refresh: true });
  assert.equal(said.aveia.access, false);
  assert.equal(said.aveia.configured, true);
  await blocked.beat([blocked.turn(1)]);
  assert.equal(blocked.net.calls.length, 0, "without the permission nothing is sent");
  allowed = true;
  assert.equal((await blocked.router.accountChanged()).aveia.available, true, "allowing it again needs no new login");
});

test("a question that was on its way when the server changed does not bring the old login back", async () => {
  let release;
  let asked = 0;
  const slow = new Promise((done) => { release = done; });
  const b = bench({ canReach: async () => { asked += 1; if (asked === 2) await slow; return true; } });
  await b.router.look();
  const first = b.router.accountChanged();
  await new Promise((done) => setTimeout(done, 5));
  await b.storage.set({ server: "https://other.example", aveia: { baseUrl: "https://other.example", token: "", email: "", name: "" } });
  await b.router.accountChanged();
  release();
  await first;
  b.net.calls.length = 0;
  const said = await b.beat([b.turn(1)]);
  assert.equal(said.aveia.baseUrl, "https://other.example");
  assert.equal(b.net.calls.length, 0, "nothing goes to the server the person left");
});

test("a redirect is never followed with the login or the captions", async () => {
  const b = bench();
  const modes = [];
  const router = createRouter({ origins, fetch: async (url, init) => { modes.push(init.redirect); return b.net.fetch(url, init); }, storage: b.storage, memory: b.memory });
  await router.look({ refresh: true });
  await router.speakers({ room: "abc-defg-hij", inCall: true, turns: [b.turn(1)] });
  assert.ok(modes.length >= 2);
  assert.deepEqual([...new Set(modes)], ["error"]);
});

test("an address is https, or http on this computer, and nothing else", () => {
  const good = { "https://aveia.example/conectar-extensao": "https://aveia.example", "aveia.example": "https://aveia.example", " AVEIA.example/x?y ": "https://aveia.example", "https://aveia.example:8443/": "https://aveia.example:8443", "http://localhost:3000/x": "http://localhost:3000", "localhost:3000": "http://localhost:3000", "http://127.0.0.1:8080": "http://127.0.0.1:8080" };
  for (const [typed, origin] of Object.entries(good)) assert.equal(originOf(typed), origin, typed);
  for (const bad of ["http://aveia.example", "http://localhost.evil.example", "https://*", "https://*.example", "https://user:pw@aveia.example", "http://user@localhost:3000", "javascript:alert(1)", "file:///etc/hosts", "chrome://extensions", "https://", "two words", "", null, 7]) assert.equal(originOf(bad), "", String(bad));
  assert.equal(patternOf("https://aveia.example"), "https://aveia.example/*");
  assert.equal(patternOf("http://localhost:3000"), "http://localhost/*");
});

function fakeBrowser({ granted = [], kept = {}, answer = () => ({ status: 401, json: async () => ({ error: "unauthenticated" }) }) } = {}) {
  const storage = shelf(kept);
  const hosts = new Set(["https://meet.google.com/*", ...granted]);
  const seen = { asked: [], scripts: [], hosts, storage };
  const ext = {
    permissions: {
      contains: async ({ origins: wanted }) => wanted.every((one) => hosts.has(one)),
      remove: async ({ origins: gone }) => gone.every((one) => hosts.delete(one)),
      getAll: async () => ({ origins: [...hosts] }),
    },
    scripting: {
      getRegisteredContentScripts: async () => seen.scripts,
      unregisterContentScripts: async () => { seen.scripts = []; },
      registerContentScripts: async (added) => { if (seen.scripts.length) throw new Error("Duplicate script ID"); seen.scripts = added; },
    },
  };
  const fetch = async (url, init) => { seen.asked.push({ url, init }); return answer(url); };
  return Object.assign(seen, { servers: createServers({ ext, storage, fetch, origins: unbuilt }) });
}

test("a server is used only after the browser allows it and it answers as ZumZum", async () => {
  const b = fakeBrowser();
  assert.deepEqual(await b.servers.choose("http://zumzum.example"), { ok: false, error: "invalid" });
  assert.deepEqual(await b.servers.choose("https://zumzum.example"), { ok: false, error: "no-access" });
  assert.equal(b.asked.length, 0, "nothing is sent before the permission");
  b.hosts.add("https://zumzum.example/*");
  assert.deepEqual(await b.servers.choose("https://zumzum.example/any/page"), { ok: true, origin: "https://zumzum.example" });
  assert.equal(b.asked.length, 1);
  assert.equal(b.asked[0].url, "https://zumzum.example/api/ext/me");
  assert.equal(b.asked[0].init.credentials, "omit");
  assert.equal(b.asked[0].init.redirect, "manual");
  assert.equal(b.asked[0].init.headers, undefined, "no token goes in the first question");
  assert.equal(b.storage.held.server, "https://zumzum.example");
  assert.deepEqual(b.scripts.map(({ matches, js }) => ({ matches, js })), [{ matches: ["https://zumzum.example/*"], js: ["aveia-origin.js", "aveia-connect.js"] }]);
});

test("an address that is not ZumZum changes nothing and gives its permission back", async () => {
  const answers = {
    "https://login.example": { status: 0 },
    "https://shop.example": { status: 200, json: async () => ({ error: "unauthenticated" }) },
    "https://api.example": { status: 401, json: async () => ({ message: "no" }) },
    "https://page.example": { status: 401, json: async () => { throw new SyntaxError("not json"); } },
    "https://null.example": { status: 401, json: async () => null },
  };
  for (const [origin, answer] of Object.entries(answers)) {
    const b = fakeBrowser({ granted: [`${origin}/*`, "https://aveia.example/*"], kept: { aveia: { baseUrl: AVEIA, token: TOKEN } }, answer: () => answer });
    assert.deepEqual(await b.servers.choose(origin), { ok: false, error: "stranger" }, origin);
    assert.deepEqual(b.storage.held, { aveia: { baseUrl: AVEIA, token: TOKEN } }, "the server in use and its login stay");
    assert.deepEqual([...b.hosts], ["https://meet.google.com/*", "https://aveia.example/*"]);
  }
  const away = fakeBrowser({ granted: ["https://away.example/*"], answer: () => { throw new TypeError("Failed to fetch"); } });
  assert.deepEqual(await away.servers.choose("https://away.example"), { ok: false, error: "offline" });
  assert.deepEqual(away.storage.held, {});
});

test("changing the server drops the old login, permission and page script, and the same server keeps them", async () => {
  const b = fakeBrowser({ granted: ["https://aveia.example/*", "https://zumzum.example/*"], kept: { aveia: { baseUrl: AVEIA, token: TOKEN } } });
  await b.servers.watch();
  assert.deepEqual(b.scripts[0].matches, ["https://aveia.example/*"]);
  assert.equal((await b.servers.choose(AVEIA)).ok, true);
  assert.equal(b.storage.held.aveia.token, TOKEN);
  assert.equal((await b.servers.choose("https://zumzum.example")).ok, true);
  assert.deepEqual(b.storage.held.aveia, { baseUrl: "https://zumzum.example", token: "", email: "", name: "" });
  assert.deepEqual([...b.hosts], ["https://meet.google.com/*", "https://zumzum.example/*"]);
  assert.deepEqual(b.scripts[0].matches, ["https://zumzum.example/*"]);
  b.hosts.delete("https://zumzum.example/*");
  await Promise.all([b.servers.watch(), b.servers.watch()]);
  assert.deepEqual(b.scripts, [], "a permission taken back takes the page script with it");
});

test("two choices at the same time end in the last one, with only its permission", async () => {
  const b = fakeBrowser({ granted: ["https://one.example/*", "https://two.example/*"] });
  const both = await Promise.all([b.servers.choose("https://one.example"), b.servers.choose("https://two.example")]);
  assert.deepEqual(both.map(({ ok }) => ok), [true, true]);
  assert.equal(b.storage.held.server, "https://two.example");
  assert.deepEqual([...b.hosts], ["https://meet.google.com/*", "https://two.example/*"]);
  assert.deepEqual(b.scripts[0].matches, ["https://two.example/*"]);
});

test("an install that never signed in keeps the address it was built for, read from the permission it had", async () => {
  const before = fakeBrowser({ granted: ["https://aveia.example/*"] });
  await before.servers.adoptGranted();
  assert.equal(before.storage.held.server, AVEIA);
  for (const granted of [[], ["https://*/*"], ["http://localhost/*"], ["https://a.example/*", "https://b.example/*"]]) {
    const b = fakeBrowser({ granted });
    await b.servers.adoptGranted();
    assert.deepEqual(b.storage.held, {}, granted.join());
  }
  const chosen = fakeBrowser({ granted: ["https://aveia.example/*"], kept: { server: "https://zumzum.example" } });
  await chosen.servers.adoptGranted();
  assert.equal(chosen.storage.held.server, "https://zumzum.example");
});

test("only the extension's own pages can change the server or sign out", () => {
  const background = readFileSync(join(EXT, "background.js"), "utf8");
  const own = /const OWN_PAGE_ACTS = \{([\s\S]*?)\n\};/.exec(background)[1];
  assert.deepEqual([...own.matchAll(/^ {2}"([a-z-]+)":/gm)].map(([, name]) => name), ["aveia-sign-out", "aveia-use-server"]);
  assert.match(background, /String\(sender\.url \|\| ""\)\.startsWith\(OWN_PAGES\)/);
});

test("names leave the call's page only while the account records", () => {
  const content = readFileSync(join(EXT, "content.js"), "utf8");
  assert.match(content, /const sent = recording \? turns\.pending\(\)\.slice\(-BATCH\) : \[\];/);
  assert.match(content, /if \(said && !said\.unknown\) recording = said\.recording === true;/);
});

function fakePage(origin) {
  const page = { location: { origin }, posted: [], heard: [] };
  page.addEventListener = (kind, fn) => page.heard.push([kind, fn]);
  page.postMessage = (data, to) => page.posted.push([data, to]);
  return page;
}

test("the page hears that the extension is here even when its own script runs after the first announce", async () => {
  const ready = [{ type: "aveia-extension-ready" }, "https://aveia.example"];
  const storage = shelf({ server: AVEIA });
  const page = fakePage("https://aveia.example");
  const later = [];
  page.document = { readyState: "loading", addEventListener: (kind, fn) => later.push([kind, fn]) };
  await listen({ page, storage, origins: unbuilt });
  assert.deepEqual(page.posted, [ready], "once right away, for a page that is already listening");
  assert.deepEqual(later.map(([kind]) => kind), ["DOMContentLoaded"]);
  later[0][1]();
  assert.deepEqual(page.posted, [ready, ready], "and again when the page's own scripts have run");
  const loaded = page.heard.find(([kind]) => kind === "load");
  loaded[1]();
  assert.equal(page.posted.length, 3, "and once more when everything has loaded");

  const parsed = fakePage("https://aveia.example");
  parsed.document = { readyState: "interactive", addEventListener: () => assert.fail("the document was already parsed") };
  await listen({ page: parsed, storage, origins: unbuilt });
  assert.deepEqual(parsed.heard.map(([kind]) => kind), ["message", "load"]);

  const done = fakePage("https://aveia.example");
  done.document = { readyState: "complete", addEventListener: () => assert.fail("the document was already loaded") };
  await listen({ page: done, storage, origins: unbuilt });
  assert.deepEqual(done.heard.map(([kind]) => kind), ["message"]);
  assert.deepEqual(done.posted, [ready]);
});

test("the token is taken only from the page of the chosen server, and the page is told it arrived", async () => {
  const page = fakePage("https://aveia.example");
  const storage = shelf({ server: AVEIA });
  const heard = await listen({ page, storage, origins: unbuilt, now: () => 42 });
  assert.deepEqual(page.posted, [[{ type: "aveia-extension-ready" }, "https://aveia.example"]]);
  assert.equal(page.heard[0][0], "message");
  const handoff = { type: "aveia-extension-token", token: TOKEN, email: "lia.moreira@aveia.example", baseUrl: "https://aveia.example" };
  assert.equal(await heard({ source: page, origin: "https://evil.example", data: handoff }), false, "another origin");
  assert.equal(await heard({ source: {}, origin: "https://aveia.example", data: handoff }), false, "a frame inside the page");
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: { ...handoff, baseUrl: "https://evil.example" } }), false, "a token that asks to be sent somewhere else");
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: { ...handoff, token: "short" } }), false);
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: { ...handoff, type: "something-else" } }), false);
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: "aveia-extension-token" }), false);
  assert.deepEqual(storage.held, { server: AVEIA });
  assert.equal(page.posted.length, 1);
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: handoff }), true);
  assert.deepEqual(storage.held.aveia, { baseUrl: "https://aveia.example", token: TOKEN, email: "lia.moreira@aveia.example", connectedAt: 42 });
  assert.deepEqual(page.posted[1], [{ type: "aveia-extension-connected" }, "https://aveia.example"]);
  assert.equal(JSON.stringify(page.posted).includes(TOKEN), false, "the token is never echoed back");

  storage.held.server = "https://zumzum.example";
  assert.equal(await heard({ source: page, origin: "https://aveia.example", data: { ...handoff, token: `${TOKEN}_late` } }), false, "a page left open on the old server is not heard");
  assert.equal(storage.held.aveia.token, TOKEN);
  for (const other of ["https://meet.google.com", "https://aveia.example"]) {
    const elsewhere = fakePage(other);
    assert.equal(await listen({ page: elsewhere, storage, origins: unbuilt }), null, "on any other site it does not even listen");
    assert.deepEqual(elsewhere.posted, [], "nor says it is there");
  }
  assert.equal(await listen({ page: fakePage("https://aveia.example"), storage: shelf(), origins: unbuilt }), null, "nor before a server is chosen");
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
  assert.equal(unbuilt.accountIn({}).baseUrl, "");
  assert.equal(origins.accountIn({}).baseUrl, AVEIA);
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
    assert.equal(done.version, "4.6.0");
    assert.deepEqual(readdirSync(out).sort(), ["aveia-chrome.zip", "aveia-firefox.xpi", "firefox"]);
    assert.equal(execFileSync("unzip", ["-t", done.chrome], { encoding: "utf8" }).includes("No errors detected"), true, "the archive is one unzip accepts");
    const chrome = JSON.parse(inZip(done.chrome, "manifest.json"));
    const firefox = JSON.parse(inZip(done.firefox, "manifest.json"));
    assert.equal("key" in chrome, false, "the store refuses a manifest with a key");
    assert.equal(chrome.manifest_version, 3);
    assert.equal(firefox.manifest_version, 2);
    assert.deepEqual(chrome.host_permissions, ["https://meet.google.com/*", "https://aveia.example/*"]);
    assert.deepEqual(chrome.permissions, ["storage", "scripting"]);
    assert.deepEqual(firefox.permissions, ["storage", "scripting", "https://meet.google.com/*", "https://aveia.example/*"]);
    assert.equal(firefox.browser_specific_settings.gecko.id, "aveia@aveia.example");
    assert.equal(firefox.browser_specific_settings.gecko.update_url, "https://aveia.example/extensao/firefox-updates.json");
    assert.deepEqual(firefox, JSON.parse(readFileSync(join(done.firefoxDir, "manifest.json"), "utf8")));
    const expected = [...CAPTION_FILES, "manifest.json", "_locales/en/messages.json", "_locales/pt_BR/messages.json", ...readdirSync(join(EXT, "icons")).map((name) => `icons/${name}`), ...readdirSync(join(EXT, "fonts")).map((name) => `fonts/${name}`)].sort();
    for (const zip of [done.chrome, done.firefox]) {
      assert.deepEqual(namesIn(zip), expected, zip);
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

test("the store package names no server and asks for nothing the published 4.5.1 did not", { skip: !canUnzip && "unzip is not on this machine" }, () => {
  const out = mkdtempSync(join(tmpdir(), "zumzum-store-"));
  try {
    const done = packForStore({ out });
    const manifest = JSON.parse(inZip(done.zip, "manifest.json"));
    assert.deepEqual(manifest.host_permissions, ["https://meet.google.com/*"]);
    assert.deepEqual(manifest.content_scripts.flatMap((one) => one.matches), ["https://meet.google.com/*"]);
    assert.deepEqual(manifest.permissions, ["storage", "scripting"], "scripting carries no warning, and was optional before");
    assert.equal("key" in manifest, false);
    assert.match(inZip(done.zip, "aveia-origin.js"), /const BUILT_FOR = "";/);
    for (const file of namesIn(done.zip)) assert.equal(execFileSync("unzip", ["-p", done.zip, file]).includes("__AVEIA_"), false, file);
    assert.deepEqual(JSON.parse(readFileSync(join(done.folder, "manifest.json"), "utf8")), manifest);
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
