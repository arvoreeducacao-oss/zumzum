import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SOURCE } from "../pack.mjs";

const load = createRequire(import.meta.url);
const { readChat, createChatFeed, clockToEpoch, SAME_MESSAGE_MS } = load(join(SOURCE, "meet-chat-feed.js"));
const { createRouter } = load(join(SOURCE, "destinations.js"));
const origins = load(join(SOURCE, "aveia-origin.js")).at("https://aveia.example");

class Node {
  constructor(tag, attrs = {}, kids = []) {
    this.tagName = tag.toUpperCase();
    this.nodeType = tag === "#text" ? 3 : 1;
    this.attrs = attrs;
    this.childNodes = [];
    this.parentElement = null;
    this.nodeValue = "";
    for (const kid of kids) {
      const node = typeof kid === "string" ? Object.assign(new Node("#text"), { nodeValue: kid }) : kid;
      node.parentElement = this;
      this.childNodes.push(node);
    }
  }
  getAttribute(name) { return name in this.attrs ? this.attrs[name] : null; }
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
  get textContent() { return this.nodeType === 3 ? this.nodeValue : this.childNodes.map((kid) => kid.textContent).join(""); }
  querySelector(selector) { return this.querySelectorAll(selector)[0] || null; }
  querySelectorAll(selector) {
    const found = [];
    const walk = (node) => { for (const kid of node.childNodes) { if (kid.matches(selector)) found.push(kid); walk(kid); } };
    walk(this);
    return found;
  }
}

const el = (tag, attrs, kids) => new Node(tag, attrs, kids);
const page = (...kids) => el("body", {}, kids);

const panelGroup = (author, clock, messages) => el("div", { class: "Ss4fHf" }, [
  el("div", {}, [el("div", { class: "poVWob" }, [author]), el("div", { class: "MuzmKe" }, [clock])]),
  el("div", {}, messages.map(([id, text]) => el("div", { "data-message-id": id }, [el("div", { jsname: "dTKtvb" }, [el("div", {}, [text])])]))),
]);

const at = (hour, minute) => new Date(2026, 2, 2, hour, minute, 0, 0).getTime();

test("the chat is read from what meet already shows, with author, text and time", () => {
  const call = page(
    panelGroup("Nadia Kessler", "14:05", [["m-1", "Acho que dá para fazer de outro jeito"], ["m-2", "E depois revisamos"]]),
    panelGroup("Caio Tavares", "2:07 PM", [["m-3", "Combinado"]]),
    el("div", { "data-message-id": "m-4", "data-sender-name": "Falcone Lima" }, [el("div", { jsname: "dTKtvb" }, ["Mandei o link"])]),
    el("div", { "data-message-id": "m-5" }, [el("div", { jsname: "dTKtvb" }, ["sem autor por perto"])]),
    el("div", { "data-message-id": "" }, ["sem id"]),
  );
  assert.deepEqual(readChat(call), [
    { id: "m-1", author: "Nadia Kessler", self: false, text: "Acho que dá para fazer de outro jeito", epoch: 0, clock: "14:05" },
    { id: "m-2", author: "Nadia Kessler", self: false, text: "E depois revisamos", epoch: 0, clock: "14:05" },
    { id: "m-3", author: "Caio Tavares", self: false, text: "Combinado", epoch: 0, clock: "2:07 PM" },
    { id: "m-4", author: "Falcone Lima", self: false, text: "Mandei o link", epoch: 0, clock: "" },
  ]);
  assert.deepEqual(readChat(page()), [], "no chat on the page reads as nothing");
  assert.deepEqual(readChat(call, (id) => id !== "m-3").map((one) => one.id), ["m-3"], "messages already read are skipped");
});

test("the meet clock becomes the time of the message, never in the future", () => {
  const now = at(14, 10);
  assert.equal(clockToEpoch("14:05", now), at(14, 5));
  assert.equal(clockToEpoch("2:07 PM", now), at(14, 7));
  assert.equal(clockToEpoch("12:30 a.m.", now), at(0, 30));
  assert.equal(clockToEpoch("23:58", now), at(23, 58) - 24 * 60 * 60 * 1000, "a clock ahead of now is yesterday");
  assert.equal(clockToEpoch("", now), 0);
});

test("a message is queued once, even when meet draws it again, in the toast and in the panel", () => {
  const clock = { at: at(14, 10) };
  const feed = createChatFeed({ now: () => clock.at });
  const first = { id: "m-1", author: "Nadia Kessler", self: false, text: "Acho que dá para fazer de outro jeito", epoch: 0, clock: "" };
  feed.observe([first]);
  feed.observe([first]);
  clock.at += 5000;
  feed.observe([{ ...first, id: "painel-m-1", clock: "14:10" }]);
  assert.deepEqual(feed.pending(), [{ key: "m-1", author: "Nadia Kessler", text: "Acho que dá para fazer de outro jeito", at: at(14, 10) }]);
  clock.at += SAME_MESSAGE_MS + 60000;
  feed.observe([{ ...first, id: "m-9" }]);
  assert.equal(feed.size, 2, "the same words much later are a new message");
  feed.observe([{ id: "m-10", author: "Caio Tavares", text: "Combinado", epoch: 0, clock: "14:11" }]);
  const sent = feed.pending();
  assert.equal(sent[2].at, at(14, 11), "a message read from the panel keeps the minute meet shows");
  feed.settle(sent.slice(0, 2));
  assert.deepEqual(feed.pending().map((one) => one.key), ["m-10"]);
  feed.forget();
  assert.equal(feed.size, 0);
  feed.observe([{ id: "m-10", author: "Caio Tavares", text: "Combinado", epoch: 0, clock: "14:11" }]);
  assert.equal(feed.size, 0, "what was already read is not read again");
});

test("the chat goes to aveia by its own route, with the token kept in the extension", async () => {
  const calls = [];
  const storage = { held: { aveia: { baseUrl: "https://aveia.example", token: "dev_token_0123456789abcdef", email: "lia.moreira@aveia.example" } }, get: async (keys) => Object.fromEntries([keys].flat().map((key) => [key, storage.held[key]])), set: async () => {} };
  const fetch = async (url, init) => {
    calls.push({ url, auth: init.headers.authorization, body: init.body ? JSON.parse(init.body) : null });
    if (url.endsWith("/api/ext/me")) return { status: 200, json: async () => ({ email: "lia.moreira@aveia.example", name: "Lia Moreira" }) };
    return { status: 200, json: async () => ({ recording: true, meetingId: "m1", now: 5000, kept: 1 }) };
  };
  const router = createRouter({ origins, fetch, storage, memory: storage, defer: () => 0, undefer: () => {} });
  const said = await router.chat({ room: "abc-defg-hij", messages: [{ key: "m-1", author: "Nadia Kessler", text: "oi", at: 1000 }] });
  assert.deepEqual(said, { recording: true, kept: 1 });
  const posted = calls.find((call) => call.url.endsWith("/api/ext/chat"));
  assert.equal(posted.url, "https://aveia.example/api/ext/chat");
  assert.equal(posted.auth, "Bearer dev_token_0123456789abcdef");
  assert.deepEqual(posted.body, { room: "abc-defg-hij", messages: [{ key: "m-1", author: "Nadia Kessler", text: "oi", at: 1000 }] });
  assert.deepEqual(await router.chat({ room: "abc-defg-hij", messages: [] }), { recording: false, kept: 0 }, "nothing to send makes no call");
  assert.equal(calls.filter((call) => call.url.endsWith("/api/ext/chat")).length, 1);
});

test("reading the chat changes nothing on the call", () => {
  const text = readFileSync(join(SOURCE, "meet-chat-feed.js"), "utf8");
  assert.doesNotMatch(text, /\.style\b|setProperty|classList|appendChild|append\(|insertAdjacent|innerHTML|\.click\(|dispatchEvent|focus\(|console\./);
});
