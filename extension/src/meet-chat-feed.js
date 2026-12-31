(function (root) {
  const MESSAGE_KNOWN = "[data-message-id]";
  const MESSAGE_TEXT_KNOWN = '[jsname="dTKtvb"]';
  const SENDER_KNOWN = "[data-sender-name], .poVWob";
  const STAMP_KNOWN = "[data-timestamp], .MuzmKe";
  const GROUP_KNOWN = '[jsname="Ypafjf"], .Ss4fHf';
  const TOAST_KNOWN = '[jsname="JDWQFb"]';
  const TOAST_AUTHOR_KNOWN = ".jxbsue";
  const TOAST_TEXT_KNOWN = ".huGk4e";
  const GROUP_DEPTH = 6;
  const CLOCK = /\b([01]?\d|2[0-3])[:h]([0-5]\d)\s*(am|pm|a\. ?m\.|p\. ?m\.)?/i;
  const SAME_MESSAGE_MS = 3 * 60 * 1000;
  const CLOCK_SLACK_MS = 2 * 60 * 1000;
  const AUTHOR_MAX = 120;
  const TEXT_MAX = 4000;
  const HELD_MAX = 500;
  const KEY_MAX = 120;

  const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();
  const cleanText = (text) => String(text || "").replace(/\r\n?/g, "\n").replace(/[ \t]+/g, " ").replace(/\n{3,}/g, "\n\n").trim();

  function textOf(el) {
    if (!el) return "";
    return typeof el.innerText === "string" && el.innerText ? el.innerText : el.textContent || "";
  }

  function upFrom(el, depth, pick) {
    for (let at = el && el.parentElement, step = 0; at && step < depth; at = at.parentElement, step++) {
      const found = pick(at);
      if (found) return found;
    }
    return null;
  }

  function onlyOne(at, selector) {
    const found = at.querySelectorAll(selector);
    if (found.length > 1) return { many: true };
    return found.length === 1 ? { one: found[0] } : null;
  }

  function nearest(message, selector) {
    const hit = upFrom(message, GROUP_DEPTH, (at) => (at.tagName === "BODY" ? { many: true } : onlyOne(at, selector)));
    return hit && hit.one ? hit.one : null;
  }

  function groupOf(message) {
    return upFrom(message, GROUP_DEPTH, (at) => (at.matches && at.matches(GROUP_KNOWN) ? at : null));
  }

  function authorOf(message, group) {
    const own = message.getAttribute("data-sender-name");
    if (own) return { author: clean(own), self: false };
    const tagged = upFrom(message, GROUP_DEPTH, (at) => (at.getAttribute("data-sender-name") ? at : null));
    if (tagged) return { author: clean(tagged.getAttribute("data-sender-name")), self: false };
    if (group) {
      const found = group.querySelector(SENDER_KNOWN);
      const author = found ? clean(found.getAttribute("data-sender-name") || textOf(found)) : "";
      return author ? { author, self: false } : { author: "", self: true };
    }
    const found = nearest(message, SENDER_KNOWN);
    return { author: found ? clean(found.getAttribute("data-sender-name") || textOf(found)) : "", self: false };
  }

  function stampOf(message, group) {
    if (message.getAttribute("data-sender-name")) return { epoch: 0, clock: "" };
    const found = group ? group.querySelector(STAMP_KNOWN) : nearest(message, STAMP_KNOWN);
    if (!found) return { epoch: 0, clock: "" };
    const epoch = Number(found.getAttribute("data-timestamp"));
    return { epoch: Number.isSafeInteger(epoch) && epoch > 0 ? (epoch < 1e12 ? epoch * 1000 : epoch) : 0, clock: clean(textOf(found)) };
  }

  function clockToEpoch(clock, now) {
    const found = CLOCK.exec(String(clock || ""));
    if (!found) return 0;
    let hour = Number(found[1]);
    const minute = Number(found[2]);
    const half = (found[3] || "").toLowerCase().replace(/[ .]/g, "");
    if (half === "pm" && hour < 12) hour += 12;
    if (half === "am" && hour === 12) hour = 0;
    const day = new Date(now);
    day.setHours(hour, minute, 0, 0);
    let at = day.getTime();
    if (at > now + CLOCK_SLACK_MS) at -= 24 * 60 * 60 * 1000;
    return at;
  }

  function messageText(message) {
    const parts = [...message.querySelectorAll(MESSAGE_TEXT_KNOWN)].map((el) => cleanText(textOf(el))).filter(Boolean);
    return parts.length ? parts.join("\n") : cleanText(textOf(message));
  }

  function hashOf(text) {
    let hash = 0;
    for (let at = 0; at < text.length; at++) hash = (Math.imul(hash, 31) + text.charCodeAt(at)) | 0;
    return (hash >>> 0).toString(36);
  }

  function readToasts(doc, known, ids, out) {
    for (const toast of doc.querySelectorAll(TOAST_KNOWN)) {
      const author = clean(textOf(toast.querySelector(TOAST_AUTHOR_KNOWN)));
      const text = cleanText(textOf(toast.querySelector(TOAST_TEXT_KNOWN)));
      if (!author || author.length > AUTHOR_MAX || !text || text.length > TEXT_MAX) continue;
      const holder = upFrom(toast, 2, (at) => (at.getAttribute("data-key") ? at : null));
      const id = `toast-${hashOf(`${author}\u0000${text}`)}-${clean(holder ? holder.getAttribute("data-key") : "")}`.slice(0, KEY_MAX);
      if (ids.has(id) || known(id)) continue;
      ids.add(id);
      out.push({ id, author, self: false, text, epoch: 0, clock: "" });
    }
  }

  function readChat(doc, known = () => false) {
    const out = [];
    const ids = new Set();
    for (const message of doc.querySelectorAll(MESSAGE_KNOWN)) {
      const id = clean(message.getAttribute("data-message-id")).slice(0, KEY_MAX);
      if (!id || ids.has(id) || known(id)) continue;
      if (upFrom(message, GROUP_DEPTH, (at) => at.matches && at.matches(MESSAGE_KNOWN))) continue;
      const group = groupOf(message);
      const { author, self } = authorOf(message, group);
      const text = messageText(message);
      if ((!author && !self) || author.length > AUTHOR_MAX || !text || text.length > TEXT_MAX) continue;
      ids.add(id);
      const stamp = stampOf(message, group);
      out.push({ id, author, self, text, epoch: stamp.epoch, clock: stamp.clock });
    }
    readToasts(doc, known, ids, out);
    return out;
  }

  function createChatFeed({ now = Date.now } = {}) {
    const byId = new Map();
    const recent = [];
    let queue = [];

    const fingerprint = (author, text) => `${author.toLowerCase()}\u0000${text}`;

    function seenLately(print, at) {
      return recent.some((one) => one.print === print && Math.abs(one.at - at) <= SAME_MESSAGE_MS);
    }

    function observe(items) {
      const clock = now();
      for (const item of items || []) {
        if (!item || !item.id || (!item.author && !item.self) || !item.text) continue;
        if (byId.has(item.id)) continue;
        const stamped = item.epoch && item.epoch <= clock + CLOCK_SLACK_MS ? item.epoch : clockToEpoch(item.clock, clock);
        const at = stamped && stamped <= clock + CLOCK_SLACK_MS ? Math.min(stamped, clock) : clock;
        byId.set(item.id, at);
        const print = fingerprint(item.self ? "" : item.author, item.text);
        if (seenLately(print, at)) continue;
        recent.push({ print, at });
        queue.push(item.self ? { key: item.id, author: item.author, self: true, text: item.text, at } : { key: item.id, author: item.author, text: item.text, at });
      }
      if (byId.size > HELD_MAX * 4) {
        const keep = [...byId].slice(-HELD_MAX * 2);
        byId.clear();
        for (const [id, at] of keep) byId.set(id, at);
      }
      const edge = clock - SAME_MESSAGE_MS * 2;
      while (recent.length && recent[0].at < edge) recent.shift();
      if (queue.length > HELD_MAX) queue.splice(0, queue.length - HELD_MAX);
    }

    function pending() {
      return queue.map((one) => ({ ...one }));
    }

    function settle(sent) {
      const done = new Set((sent || []).map((one) => one.key));
      queue = queue.filter((one) => !done.has(one.key));
    }

    function forget() {
      queue = [];
    }

    return { observe, pending, settle, forget, knows: (id) => byId.has(id), get size() { return queue.length; } };
  }

  const api = { readChat, createChatFeed, clockToEpoch, SAME_MESSAGE_MS };
  root.AveiaMeetChatFeed = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
