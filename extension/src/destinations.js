(function (root) {
  const builtOrigins = root.AveiaOrigin || (typeof require === "function" ? require("./aveia-origin.js") : null);
  const BATCH = 500;
  const CHAT_BATCH = 200;
  const CAPTION_BATCH = 100;
  const ASK_TIMEOUT = 8000;
  const WHO_EVERY = 60000;
  const CONSENT_CHARS = 500;

  function createAveiaLink({ fetch, storage, origins = builtOrigins, canReach = async () => true, now = Date.now, timeout = ASK_TIMEOUT, defer = setTimeout, undefer = clearTimeout }) {
    let held = null;
    let turn = 0;
    let who = { email: "", name: "", at: 0, error: "" };

    const forget = () => { held = null; turn += 1; who = { email: "", name: "", at: 0, error: "" }; };

    const read = async () => {
      if (held) return held;
      const asked = turn;
      let saved = {};
      try { saved = await storage.get(origins.KEYS); } catch {}
      const { baseUrl, kept } = origins.accountIn(saved);
      const access = !!baseUrl && await canReach(baseUrl);
      const found = { baseUrl, access, token: access && typeof kept.token === "string" ? kept.token : "", email: typeof kept.email === "string" ? kept.email : "", name: typeof kept.name === "string" ? kept.name : "", expired: kept.expired === true };
      if (asked !== turn) return read();
      held = found;
      return held;
    };

    async function call(path, init) {
      const config = await read();
      if (!config.token) return { kind: "signed-out", error: "signed-out" };
      const stop = typeof AbortController === "function" ? new AbortController() : null;
      const giveUp = defer(() => stop && stop.abort(), timeout);
      try {
        const res = await fetch(`${config.baseUrl}${path}`, { ...init, credentials: "omit", cache: "no-store", redirect: "error", signal: stop ? stop.signal : undefined, headers: { ...(init.headers || {}), authorization: `Bearer ${config.token}` } });
        if (res.status === 401) {
          if (held !== config) return { kind: "offline", error: "changed" };
          forget();
          try { await storage.set({ aveia: { baseUrl: config.baseUrl, token: "", email: config.email, name: config.name, expired: true } }); } catch {}
          return { kind: "unauthorized", error: "unauthorized" };
        }
        if (res.status >= 500 || res.status === 408 || res.status === 429) return { kind: "offline", error: `http-${res.status}` };
        if (res.status < 200 || res.status >= 300) return { kind: "rejected", error: `http-${res.status}` };
        let said;
        try { said = await res.json(); } catch { return { kind: "offline", error: "bad-answer" }; }
        return { ok: true, said: said && typeof said === "object" ? said : {} };
      } catch { return { kind: "offline", error: "offline" }; } finally { undefer(giveUp); }
    }

    return {
      changed: forget,
      config: read,
      async speakers(body) {
        const answer = await call("/api/ext/speakers", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { ok: false, ...answer };
      },
      async chat(body) {
        const answer = await call("/api/ext/chat", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
        return { ok: false, ...answer };
      },
      async whoAmI(how) {
        const config = await read();
        if (!config.token) return { connected: false, email: config.email, expired: config.expired, baseUrl: config.baseUrl, access: config.access, error: "" };
        if (how !== "force" && who.at && (how !== "fresh" || now() - who.at < WHO_EVERY)) return { connected: true, email: who.email || config.email, name: who.name, baseUrl: config.baseUrl, access: true, error: who.error || "" };
        const answer = await call("/api/ext/me", { method: "GET" });
        if (answer.ok) {
          who = { email: typeof answer.said.email === "string" ? answer.said.email : config.email, name: typeof answer.said.name === "string" ? answer.said.name : "", at: now(), error: "" };
          return { connected: true, email: who.email, name: who.name, baseUrl: config.baseUrl, access: true, error: "" };
        }
        if (answer.kind === "unauthorized") return { connected: false, email: config.email, expired: true, baseUrl: config.baseUrl, access: true, error: "unauthorized" };
        who = { email: who.email, name: who.name, at: now(), error: answer.error || "offline" };
        return { connected: true, email: who.email || config.email, name: who.name, baseUrl: config.baseUrl, access: true, error: who.error };
      },
      async consent() {
        const answer = await call("/api/ext/preferences", { method: "GET" });
        const said = answer.ok && answer.said.consent && typeof answer.said.consent === "object" ? answer.said.consent : null;
        if (!said || typeof said.message !== "string") return null;
        return { message: said.message.trim().slice(0, CONSENT_CHARS), autoPostMeet: said.autoPostMeet === true };
      },
      async signOut() {
        const config = await read();
        try { await storage.set({ aveia: { baseUrl: config.baseUrl, token: "", email: "", name: "" } }); } catch {}
        forget();
      }
    };
  }

  function createRouter({ fetch, storage, memory = storage, origins = builtOrigins, canReach, now = Date.now, defer, undefer }) {
    const link = createAveiaLink({ fetch, storage, origins, canReach, now, ...(defer ? { defer, undefer } : {}) });
    let consent = { meetingId: "", message: "", posted: false };
    let account = { connected: false, email: "", expired: false, baseUrl: origins.DEFAULT_BASE, access: false, error: "" };
    let live = { recording: false, meetingId: "", readCaptions: false, error: "" };
    let savedAs = "";

    const keep = async () => {
      const snapshot = JSON.stringify({ consent });
      if (snapshot === savedAs) return;
      savedAs = snapshot;
      try { await memory.set({ speakers: JSON.parse(snapshot) }); } catch {}
    };

    const greet = async (how) => { account = await link.whoAmI(how); return account; };

    const ready = (async () => {
      let saved = {};
      try { saved = (await memory.get("speakers")).speakers || {}; } catch {}
      if (saved.consent && typeof saved.consent === "object") consent = { meetingId: String(saved.consent.meetingId || ""), message: String(saved.consent.message || "").slice(0, CONSENT_CHARS), posted: saved.consent.posted === true };
      await greet("held");
    })();

    async function learnConsent(meetingId) {
      if (!meetingId || consent.meetingId === meetingId) return;
      consent = { meetingId, message: "", posted: false };
      const said = await link.consent().catch(() => null);
      if (said && said.autoPostMeet && said.message && consent.meetingId === meetingId) consent.message = said.message;
    }

    function state() {
      const aveia = { available: account.connected, email: account.email || "", expired: !!account.expired, configured: !!account.baseUrl, access: account.access === true, baseUrl: account.baseUrl, connectUrl: account.baseUrl ? `${account.baseUrl}/conectar-extensao` : "", error: live.error || account.error || "" };
      return { recording: live.recording, meetingId: live.meetingId, readCaptions: live.recording && live.readCaptions === true, now: now(), aveia };
    }

    async function speakers(message) {
      await ready;
      await greet("held");
      const turns = Array.isArray(message.turns) ? message.turns.slice(0, BATCH) : [];
      const captions = Array.isArray(message.captions) ? message.captions.slice(0, CAPTION_BATCH) : [];
      const inCall = message.inCall === true && message.left !== true && message.gone !== true;
      if (!account.connected || (!inCall && turns.length === 0 && captions.length === 0)) { live = { recording: false, meetingId: "", readCaptions: false, error: "" }; return { ...state(), unknown: !account.connected }; }
      const answer = await link.speakers({ room: typeof message.room === "string" ? message.room : "", turns, captions });
      if (!answer.ok) {
        live = { ...live, error: answer.error || "offline" };
        if (answer.kind === "unauthorized") await greet("force");
        return { ...state(), unknown: true };
      }
      live = { recording: answer.said.recording === true, meetingId: answer.said.meetingId == null ? "" : String(answer.said.meetingId), readCaptions: answer.said.readCaptions === true, error: "" };
      account = { ...account, error: "" };
      const said = state();
      if (live.recording && inCall) {
        await learnConsent(live.meetingId);
        await keep();
        if (consent.meetingId === live.meetingId && consent.message && !consent.posted) return { ...said, consent: { meetingId: consent.meetingId, message: consent.message } };
      }
      return said;
    }

    async function chat(message) {
      await ready;
      const messages = Array.isArray(message.messages) ? message.messages.slice(0, CHAT_BATCH) : [];
      if (!account.connected || messages.length === 0) return { recording: live.recording, kept: 0 };
      const answer = await link.chat({ room: typeof message.room === "string" ? message.room : "", messages });
      if (!answer.ok) return { recording: live.recording, kept: 0, error: answer.error || "offline" };
      return { recording: answer.said.recording === true, kept: Number(answer.said.kept) || 0 };
    }

    async function look(message = {}) {
      await ready;
      await greet(message.refresh === true ? "fresh" : "held");
      return state();
    }

    async function consentPosted(meetingId) {
      await ready;
      if (meetingId && consent.meetingId === String(meetingId)) consent.posted = true;
      await keep();
      return state();
    }

    async function accountChanged() {
      await ready;
      link.changed();
      live = { recording: false, meetingId: "", readCaptions: false, error: "" };
      await greet("force");
      return state();
    }

    async function signOut() {
      await ready;
      await link.signOut();
      live = { recording: false, meetingId: "", readCaptions: false, error: "" };
      await greet("held");
      return state();
    }

    return { speakers, chat, look, consentPosted, accountChanged, signOut, state, ready };
  }

  const api = { BATCH, createAveiaLink, createRouter };
  root.AveiaDestinations = api;
  if (typeof module !== "undefined" && module.exports) module.exports = api;
})(typeof globalThis !== "undefined" ? globalThis : this);
