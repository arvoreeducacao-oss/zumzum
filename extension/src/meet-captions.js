(function (root) {
  const REGION_LABEL = /caption|legenda|subt[ií]tulo|untertitel|sous-titres|sottotitoli/i;
  const REGION_KNOWN = '[jsname="dsyhDe"], .a4cQT, .iOzk7';
  const BLOCK_KNOWN = ".nMcdL, .TBMuR";
  const SPEAKER_KNOWN = ".NWpY1d, .zs7s8d, .KcIKyf";
  const TEXT_KNOWN = ".ygicle, .iTTPOb, .bh44bd";
  const TURN_ON = /(turn on|ativar|activar|aktivieren|activer|attiva).{0,24}(caption|legenda|subt|untertitel|sous-titres|sottotitoli)/i;
  const TURN_OFF = /(turn off|desativar|desactivar|deaktivieren|d[ée]sactiver|disattiva).{0,24}(caption|legenda|subt|untertitel|sous-titres|sottotitoli)/i;
  const SPEAKER_MAX = 80;
  const TEXT_MAX = 6000;
  const QUEUE_MAX = 4000;
  const SETTLE_MS = 700;
  const ASK_AGAIN_MS = 10000;
  const USER_WINS_MS = 3000;
  const HIDE_ID = "aveia-hidden-captions";
  const OURS_KEY = "aveia-captions-ours";
  const HIDE_CSS = `${REGION_KNOWN}, [role="region"][aria-label*="egenda" i], [role="region"][aria-label*="aption" i], [role="region"][aria-label*="ubt" i] { position: fixed !important; left: -10000px !important; top: 0 !important; width: 720px !important; max-height: none !important; opacity: 0 !important; pointer-events: none !important; }`;

  const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();

  const isControl = (el) => !!el.closest && !!el.closest('button, [role="button"], [role="menu"], [role="dialog"]');

  function findRegion(doc) {
    for (const el of doc.querySelectorAll('[role="region"][aria-label], [aria-live][aria-label]')) {
      if (REGION_LABEL.test(el.getAttribute("aria-label") || "")) return el;
    }
    return doc.querySelector(REGION_KNOWN);
  }

  function textOf(el) {
    let said = "";
    const walk = (node) => {
      if (node.nodeType === 3) { said += node.nodeValue; return; }
      if (node.nodeType !== 1 || isControl(node) || node.tagName === "IMG" || node.tagName === "SVG" || node.tagName === "svg") return;
      for (const child of node.childNodes) walk(child);
      said += " ";
    };
    walk(el);
    return clean(said);
  }

  function blocksOf(region) {
    const known = [...region.querySelectorAll(BLOCK_KNOWN)];
    if (known.length) return known;
    const byFace = [];
    for (const face of region.querySelectorAll("img")) {
      if (isControl(face)) continue;
      let named = face.parentElement;
      while (named && named !== region && !textOf(named)) named = named.parentElement;
      if (!named || named === region) continue;
      const name = textOf(named);
      let block = named;
      while (block && block !== region && textOf(block).length <= name.length) block = block.parentElement;
      if (!block || block === region || block.querySelectorAll("img").length !== 1) continue;
      if (!byFace.includes(block)) byFace.push(block);
    }
    if (byFace.length || region.querySelector("img")) return byFace;
    let at = region;
    for (let depth = 0; depth < 6; depth++) {
      const kids = [...at.children].filter((kid) => !isControl(kid) && textOf(kid));
      if (kids.length !== 1) return kids;
      at = kids[0];
    }
    return [at];
  }

  function readBlock(block) {
    const whole = textOf(block);
    if (!whole) return null;
    const named = block.querySelector(SPEAKER_KNOWN);
    const worded = block.querySelector(TEXT_KNOWN);
    if (named && worded) return { speaker: clean(named.textContent).slice(0, SPEAKER_MAX), text: textOf(worded).slice(0, TEXT_MAX) };
    let speaker = named ? clean(named.textContent) : "";
    if (!speaker) {
      const parts = [...block.children].map((kid) => textOf(kid)).filter(Boolean);
      const first = parts.length > 1 ? parts[0] : "";
      if (first && first.length <= SPEAKER_MAX && whole.startsWith(first)) speaker = first;
    }
    const text = worded ? textOf(worded) : speaker && whole.startsWith(speaker) ? clean(whole.slice(speaker.length)) : whole;
    return text ? { speaker: speaker.slice(0, SPEAKER_MAX), text: text.slice(0, TEXT_MAX) } : null;
  }

  function readCaptions(doc) {
    const region = findRegion(doc);
    if (!region) return { region: null, blocks: [] };
    const blocks = [];
    for (const el of blocksOf(region)) {
      const read = readBlock(el);
      if (read) blocks.push({ el, ...read });
    }
    return { region, blocks };
  }

  function captionButton(doc) {
    let on = null;
    let off = null;
    for (const el of doc.querySelectorAll("button[aria-label], [role='button'][aria-label]")) {
      const label = el.getAttribute("aria-label") || "";
      if (!on && TURN_ON.test(label)) on = el;
      if (!off && TURN_OFF.test(label)) off = el;
    }
    return { turnOn: on, turnOff: off };
  }

  function createShadow({ doc, session, now = Date.now, remember }) {
    const seen = new WeakMap();
    const queue = [];
    let count = 0;
    let ours = remember.get();
    let askedOnAt = 0;
    let askedOffAt = 0;

    const own = (value) => { ours = value; remember.set(value); };

    function hide() {
      if (doc.getElementById(HIDE_ID)) return;
      const style = doc.createElement("style");
      style.id = HIDE_ID;
      style.textContent = HIDE_CSS;
      (doc.head || doc.documentElement).appendChild(style);
    }

    function unhide() {
      const style = doc.getElementById(HIDE_ID);
      if (style) style.remove();
    }

    if (ours) hide();

    function note(block) {
      let known = seen.get(block.el);
      if (!known) { known = { key: `${session}-c${++count}`, text: "", speaker: "", at: now(), sent: "", changed: 0 }; seen.set(block.el, known); }
      if (block.speaker) known.speaker = block.speaker;
      if (block.text !== known.text) { known.text = block.text; known.changed = now(); }
      return known;
    }

    function collect(blocks, flush) {
      for (const block of blocks) {
        const known = note(block);
        if (known.text === known.sent) continue;
        if (!flush && known.sent && now() - known.changed < SETTLE_MS) continue;
        known.sent = known.text;
        const waiting = queue.find((one) => one.key === known.key);
        if (waiting) { waiting.text = known.text; waiting.speaker = known.speaker; }
        else queue.push({ key: known.key, speaker: known.speaker, text: known.text, seenAt: known.at });
        if (queue.length > QUEUE_MAX) queue.splice(0, queue.length - QUEUE_MAX);
      }
    }

    function keepOn(region) {
      if (region) {
        if (ours) hide();
        return;
      }
      const { turnOn } = captionButton(doc);
      if (!turnOn || now() - askedOnAt < ASK_AGAIN_MS) return;
      askedOnAt = now();
      own(true);
      hide();
      turnOn.click();
    }

    function letGo(region) {
      if (!ours) { unhide(); return; }
      const { turnOn, turnOff } = captionButton(doc);
      if (!region) {
        if (turnOn) { own(false); unhide(); askedOffAt = 0; }
        return;
      }
      hide();
      if (!askedOffAt) {
        if (!turnOff) return;
        askedOffAt = now();
        turnOff.click();
        return;
      }
      if (now() - askedOffAt > USER_WINS_MS) { own(false); unhide(); }
    }

    function tick({ wanted, inCall, flush = false }) {
      const read = readCaptions(doc);
      if (!inCall) return;
      if (wanted) {
        askedOffAt = 0;
        keepOn(read.region);
        collect(read.blocks, flush);
        return;
      }
      queue.length = 0;
      letGo(read.region);
    }

    return {
      tick,
      pending: () => queue.slice(),
      settle(sent) { for (const line of sent) { const at = queue.findIndex((one) => one.key === line.key && one.text === line.text); if (at >= 0) queue.splice(at, 1); } },
      forget() { queue.length = 0; },
      get ours() { return ours; },
    };
  }

  function pageMemory(storageOf) {
    return {
      get() { try { return storageOf().getItem(OURS_KEY) === "1"; } catch { return false; } },
      set(value) { try { if (value) storageOf().setItem(OURS_KEY, "1"); else storageOf().removeItem(OURS_KEY); } catch {} },
    };
  }

  const api = { findRegion, readCaptions, readBlock, blocksOf, captionButton, createShadow, pageMemory, HIDE_ID, HIDE_CSS };
  root.AveiaMeetCaptions = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
