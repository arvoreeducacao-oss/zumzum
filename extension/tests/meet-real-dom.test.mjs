import test from "node:test";
import assert from "node:assert/strict";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { SOURCE } from "../pack.mjs";

const load = createRequire(import.meta.url);
const meet = load(join(SOURCE, "meet-page.js"));
const { readChat, createChatFeed } = load(join(SOURCE, "meet-chat-feed.js"));
const { createTurns } = load(join(SOURCE, "speaker-turns.js"));
const real = JSON.parse(readFileSync(new URL("./fixtures/meet-real.json", import.meta.url), "utf8"));

class Node {
  constructor(tag, attrs = {}, kids = []) {
    this.tagName = tag.toUpperCase();
    this.nodeType = tag === "#text" ? 3 : 1;
    this.attrs = { ...attrs };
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

const build = (node) => (typeof node === "string" ? node : new Node(node[0], node[1], node[2].map(build)));
const body = (...trees) => new Node("body", {}, trees.map(build));

function louder(tree, participant) {
  const copy = JSON.parse(JSON.stringify(tree));
  const visit = (node) => {
    if (typeof node === "string") return;
    if (node[1].jsname === "QgSmzd") node[1].class = node[1].class.replace("gjg47c", "HX2H7");
    node[2].forEach(visit);
  };
  if (copy[1]["data-participant-id"] === participant) visit(copy);
  return copy;
}

const [other, own] = real.tiles;

test("the real meet tile gives the person's name, never the text of an icon", () => {
  assert.deepEqual(meet.readSpeakers(body(other, own)), [
    { id: "spaces/sala1/devices/102", name: "Caio Tavares", self: false, speaking: false },
    { id: "spaces/sala1/devices/101", name: "Lia Moreira", self: true, speaking: false },
  ]);
  for (const one of meet.readSpeakers(body(other, own))) assert.equal(meet.looksLikeIcon(one.name), false);
  assert.equal(meet.looksLikeIcon("frame_person"), true);
  assert.equal(meet.looksLikeIcon("Lia Moreira"), false);
});

test("the audio level of the real tile says who is speaking", () => {
  const speaking = meet.readSpeakers(body(louder(other, "spaces/sala1/devices/102"), own));
  assert.deepEqual(speaking.map((one) => [one.name, one.speaking]), [["Caio Tavares", true], ["Lia Moreira", false]]);
  let at = 1_000_000;
  const turns = createTurns({ now: () => at, session: "s" });
  turns.observe(speaking);
  at += 600; turns.observe(speaking);
  assert.deepEqual(turns.pending().map((one) => [one.speaker, one.participant]), [["Caio Tavares", "spaces/sala1/devices/102"]]);
  const mine = meet.readSpeakers(body(other, louder(own, "spaces/sala1/devices/101")));
  turns.observe(mine);
  assert.equal(turns.pending().length, 1, "the person's own tile never becomes a turn");
});

test("the real chat panel gives every message, the person's own ones marked as self", () => {
  assert.deepEqual(readChat(body(real.panel)), [
    { id: "spaces/sala1/messages/1001", author: "", self: true, text: "Bom dia a todos", epoch: 0, clock: "08:33" },
    { id: "spaces/sala1/messages/1002", author: "", self: true, text: "Mandei o link no grupo", epoch: 0, clock: "08:33" },
    { id: "spaces/sala1/messages/1003", author: "Caio Tavares", self: false, text: "Combinado, sigo daqui", epoch: 0, clock: "08:37" },
    { id: "spaces/sala1/messages/1004", author: "Caio Tavares", self: false, text: "Alguém ouviu?", epoch: 0, clock: "08:39" },
    { id: "spaces/sala1/messages/1005", author: "Caio Tavares", self: false, text: "Já volto", epoch: 0, clock: "08:39" },
  ]);
});

test("the real floating notice gives the message while the panel is closed, once", () => {
  const read = readChat(body(real.toast));
  assert.equal(read.length, 1);
  assert.match(read[0].id, /^toast-/);
  assert.deepEqual({ ...read[0], id: "" }, { id: "", author: "Caio Tavares", self: false, text: "Vou compartilhar a tela", epoch: 0, clock: "" });
  const feed = createChatFeed({ now: () => new Date(2026, 9, 29, 8, 40).getTime() });
  feed.observe(read);
  feed.observe(readChat(body(real.panel, real.toast), feed.knows));
  const sent = feed.pending();
  assert.equal(sent.length, 6);
  assert.equal(sent.filter((one) => one.text === "Vou compartilhar a tela").length, 1);
  assert.deepEqual(sent.filter((one) => one.self).map((one) => one.text), ["Bom dia a todos", "Mandei o link no grupo"]);
});
