(function (root) {
  const LEAVE = /(leave|sair d|salir de|abandonar|verlassen|quitter|abbandona).{0,16}(call|chamada|llamada|reuni|meeting|anruf|appel|chiamata)/i;
  const LEAVE_KNOWN = '[jsname="CQylAd"]';
  const REJOIN = /^(rejoin|participar novamente|voltar a participar|volver a unirse|unirse de nuevo|erneut teilnehmen|rejoindre|partecipa di nuovo)$/i;
  const CALL_PATH = /^\/(meet\/)?[a-z]{3,4}-[a-z]{4}-[a-z]{3,4}/i;
  const TILE = "[data-participant-id]";
  const SPEAKING_KNOWN = ".kssMZb";
  const LEVEL_KNOWN = '[jsname="QgSmzd"]';
  const LEVEL_LOUD = ["HX2H7", "Oaajhc", "wEsLMd", "OgVli"];
  const SELF_PREVIEW_KNOWN = ".aGWPv";
  const SELF_ICONS = new Set(["frame_person", "visual_effects"]);
  const NAME_KNOWN = "[data-self-name], span.notranslate, div.notranslate";
  const ICON_CLASS = /(^|\s)(google-symbols|google-material-icons|material-icons|material-symbols[a-z-]*)(\s|$)/;
  const ICON_TEXT = /^[a-z][a-z0-9]*(_[a-z0-9]+)+$/;
  const SELF_WORDS = /^(você|voce|you|tú|tu|vous|du)$/i;
  const SELF_TAG = /\((você|voce|you|tú|tu|vous|du)\)$/i;
  const NAME_MAX = 80;

  const clean = (text) => String(text || "").replace(/\s+/g, " ").trim();

  function inCall(doc) {
    if (doc.querySelectorAll(LEAVE_KNOWN).length) return true;
    for (const el of doc.querySelectorAll("button[aria-label], [role='button'][aria-label]")) {
      if (LEAVE.test(el.getAttribute("aria-label") || "")) return true;
    }
    return false;
  }

  function leftCall(doc) {
    for (const el of doc.querySelectorAll("button, [role='button']")) {
      if (REJOIN.test(clean(el.getAttribute("aria-label") || el.textContent))) return true;
    }
    return false;
  }

  const onCallPage = (path) => CALL_PATH.test(String(path || ""));

  function roomOf(path) {
    const found = CALL_PATH.exec(String(path || ""));
    return found ? found[0].replace(/^\/(meet\/)?/i, "").toLowerCase() : "";
  }

  const looksLikeIcon = (text) => ICON_TEXT.test(text);

  function isIcon(el) {
    return el.tagName === "I" || ICON_CLASS.test(String(el.getAttribute("class") || "")) || el.getAttribute("aria-hidden") === "true";
  }

  function nameOf(tile) {
    for (const el of tile.querySelectorAll(NAME_KNOWN)) {
      if (isIcon(el)) continue;
      const said = clean(el.getAttribute("data-self-name") || el.textContent);
      if (said && said.length <= NAME_MAX && !looksLikeIcon(said)) return said;
    }
    return "";
  }

  function isSelf(tile) {
    if (tile.querySelector(SELF_PREVIEW_KNOWN)) return true;
    for (const el of tile.querySelectorAll("i")) if (SELF_ICONS.has(clean(el.textContent))) return true;
    return false;
  }

  function speakingIn(tile) {
    const levels = tile.querySelectorAll(LEVEL_KNOWN);
    if (levels.length === 0) return !!tile.querySelector(SPEAKING_KNOWN) || !!(tile.matches && tile.matches(SPEAKING_KNOWN));
    for (const level of levels) {
      const classes = String(level.getAttribute("class") || "").split(/\s+/);
      if (LEVEL_LOUD.some((loud) => classes.includes(loud))) return true;
    }
    return false;
  }

  function readSpeakers(doc) {
    const byId = new Map();
    for (const tile of doc.querySelectorAll(TILE)) {
      const id = tile.getAttribute("data-participant-id") || "";
      if (!id) continue;
      const raw = nameOf(tile);
      const self = isSelf(tile) || SELF_TAG.test(raw) || SELF_WORDS.test(raw);
      const name = clean(raw.replace(SELF_TAG, ""));
      const speaking = speakingIn(tile);
      const known = byId.get(id);
      if (known) {
        known.speaking = known.speaking || speaking;
        known.self = known.self || self;
        if (!known.name) known.name = name;
        continue;
      }
      byId.set(id, { id, name, self, speaking });
    }
    return [...byId.values()];
  }

  const api = { inCall, leftCall, onCallPage, roomOf, readSpeakers, looksLikeIcon, clean };
  root.AveiaMeetPage = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
