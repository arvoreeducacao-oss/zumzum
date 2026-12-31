export const LIVE_PATH = "/api/app/dictation/live";
const SAMPLE_RATE = 16000;
const FINAL_WAIT_MS = 2500;
const SETTLE_MS = 120;
const PARTIAL_PAUSE_MS = 300;
const MAX_SPECULATIONS = 24;
const MAX_APP_CHARS = 120;
const PING_EVERY_MS = 15000;
const MAX_LIVE_MS = 7 * 60 * 1000;
const LANGUAGE_PATTERN = /^[a-z]{2}$/;
const SILENCE = Buffer.alloc((SAMPLE_RATE / 100) * 2);

function chunkMessage(pcm, commit) {
  return JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: pcm.toString("base64"), commit, sample_rate: SAMPLE_RATE });
}

export function wordsOf(text) {
  return text.normalize("NFC").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();
}

const appOf = (value) => (typeof value === "string" ? value.slice(0, MAX_APP_CHARS) : "");

export function languageFrom(url) {
  const value = new URL(url, "http://aveia.local").searchParams.get("language") ?? "";
  return LANGUAGE_PATTERN.test(value) ? value : "pt";
}

export function runLiveDictation({ client, authorization, language, appOrigin, fetchImpl = fetch, WebSocketImpl = globalThis.WebSocket, log = console, now = Date.now }) {
  const state = {
    start: { mode: "dictate", app: "" },
    segments: [],
    partial: "",
    session: null,
    wanted: false,
    upstream: null,
    open: false,
    queue: [],
    finish: null,
    finishedAt: 0,
    finalizing: false,
    done: false,
    speculations: new Map(),
    pause: null,
    settle: null,
    finalWait: null,
  };
  const jsonHeaders = { authorization, "content-type": "application/json" };
  const ping = setInterval(() => client.ping(), PING_EVERY_MS);
  const limit = setTimeout(() => end({ type: "error", error: "too-long" }), MAX_LIVE_MS);

  function stopTimers() {
    clearInterval(ping);
    clearTimeout(limit);
    clearTimeout(state.pause);
    clearTimeout(state.settle);
    clearTimeout(state.finalWait);
  }

  function end(message) {
    if (state.done) return;
    state.done = true;
    stopTimers();
    if (message) client.send(JSON.stringify(message));
    try {
      state.upstream?.close();
    } catch {}
    client.close(1000);
  }

  function fallback(reason) {
    log.warn?.(`[aveia] ditado ao vivo voltou para o áudio inteiro: ${reason}`);
    end({ type: "fallback", reason });
  }

  const heard = () => [...state.segments, state.partial].map((part) => part.trim()).filter(Boolean).join(" ");
  const speculationKey = (raw, app) => `${app}\n${wordsOf(raw)}`;
  const finishApp = (finish) => (typeof finish.app === "string" ? appOf(finish.app) : state.start.app);

  function sendAudio(pcm, commit = false) {
    state.upstream.send(chunkMessage(pcm, commit));
  }

  async function clean(raw, app) {
    const response = await fetchImpl(`${appOrigin}/api/app/dictation/clean`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ text: raw, app }) });
    if (!response.ok) throw new Error(`clean ${response.status}`);
    return String((await response.json()).text ?? "");
  }

  function speculate(app) {
    const raw = heard();
    if (state.start.mode !== "dictate" || !raw) return;
    const key = speculationKey(raw, app);
    if (state.speculations.has(key) || (state.speculations.size >= MAX_SPECULATIONS && !state.finish)) return;
    const cleaned = clean(raw, app).catch((error) => {
      log.warn?.(`[aveia] arrumação adiantada do ditado falhou: ${error.message}`);
      return "";
    });
    state.speculations.set(key, cleaned);
  }

  function speculateAfterPause() {
    clearTimeout(state.pause);
    state.pause = setTimeout(() => speculate(state.start.app), PARTIAL_PAUSE_MS);
  }

  async function finalize() {
    if (state.finalizing || state.done) return;
    state.finalizing = true;
    clearTimeout(state.settle);
    clearTimeout(state.finalWait);
    const closedAt = now();
    const raw = heard();
    if (!raw) {
      end({ type: "error", error: "no-speech", status: 422 });
      return;
    }
    const finish = state.finish ?? {};
    const mode = finish.mode === "command" ? "command" : "dictate";
    const app = finishApp(finish);
    const speculation = mode === "dictate" ? state.speculations.get(speculationKey(raw, app)) : undefined;
    const ready = speculation ? await speculation : "";
    const form = new FormData();
    form.set("text", raw);
    if (ready) form.set("cleaned", ready);
    form.set("mode", mode);
    form.set("app", app);
    form.set("language", language);
    form.set("ms", String(Number(finish.ms) || 0));
    if (typeof finish.selection === "string" && finish.selection) form.set("selection", finish.selection);
    let response;
    let body = {};
    try {
      response = await fetchImpl(`${appOrigin}/api/app/dictation`, { method: "POST", headers: { authorization }, body: form });
      body = await response.json().catch(() => ({}));
    } catch (error) {
      log.warn?.(`[aveia] ditado ao vivo não chegou ao servidor: ${error.message}`);
      end({ type: "error", error: "failed", status: 502 });
      return;
    }
    if (!response.ok) {
      end({ type: "error", error: body.error ?? "failed", status: response.status });
      return;
    }
    const doneAt = now();
    log.log?.(`[aveia] ditado ao vivo ${body.id}: texto fechado ${closedAt - state.finishedAt} ms depois de soltar, arrumação ${ready ? "adiantada" : `no fim`}, resposta ${doneAt - state.finishedAt} ms depois de soltar`);
    end({ type: "done", ...body, timing: { closeMs: closedAt - state.finishedAt, totalMs: doneAt - state.finishedAt, early: Boolean(ready) } });
  }

  function settleSoon() {
    clearTimeout(state.settle);
    state.settle = setTimeout(() => void finalize(), SETTLE_MS);
  }

  function commitLast() {
    sendAudio(SILENCE, true);
    state.finalWait = setTimeout(() => void finalize(), FINAL_WAIT_MS);
  }

  function onUpstream(data) {
    let message;
    try {
      message = JSON.parse(typeof data === "string" ? data : Buffer.from(data).toString("utf8"));
    } catch {
      return;
    }
    const kind = String(message.message_type ?? "");
    if (kind === "partial_transcript") {
      const text = String(message.text ?? "");
      const changed = text !== state.partial;
      state.partial = text;
      if (!state.done) client.send(JSON.stringify({ type: "partial", text: heard() }));
      if (changed && !state.finish) speculateAfterPause();
      return;
    }
    if (kind === "committed_transcript") {
      const text = String(message.text ?? "").trim();
      if (text) state.segments.push(text);
      state.partial = "";
      if (state.finish) {
        settleSoon();
      } else {
        clearTimeout(state.pause);
        speculate(state.start.app);
      }
      return;
    }
    if (kind.endsWith("error") || ["quota_exceeded", "rate_limited", "commit_throttled", "queue_overflow", "resource_exhausted", "session_time_limit_exceeded"].includes(kind)) {
      if (state.finish && heard()) void finalize();
      else fallback(kind);
    }
  }

  async function prepareSession() {
    let response;
    try {
      response = await fetchImpl(`${appOrigin}/api/app/dictation/session`, { method: "POST", headers: jsonHeaders, body: JSON.stringify({ language, commit: "vad" }) });
    } catch (error) {
      fallback(`session ${error.message}`);
      return;
    }
    if (response.status === 401) {
      end({ type: "error", error: "unauthorized", status: 401 });
      return;
    }
    const body = response.ok ? await response.json().catch(() => ({})) : {};
    if (!body.realtime?.url) {
      fallback(response.ok ? "no-realtime" : `session ${response.status}`);
      return;
    }
    state.session = body.realtime;
    openUpstream();
  }

  function openUpstream() {
    if (state.done || !state.session || !state.wanted || state.upstream) return;
    const upstream = new WebSocketImpl(state.session.url);
    state.upstream = upstream;
    upstream.addEventListener("open", () => {
      state.open = true;
      for (const pcm of state.queue.splice(0)) sendAudio(pcm);
      if (state.finish) commitLast();
    });
    upstream.addEventListener("message", (event) => onUpstream(event.data));
    upstream.addEventListener("error", () => {
      if (state.finish && heard()) void finalize();
      else if (!state.done) fallback("upstream-error");
    });
    upstream.addEventListener("close", () => {
      if (state.done || state.finalizing) return;
      if (state.finish && heard()) void finalize();
      else fallback("upstream-closed");
    });
  }

  client.on("message", (data, binary) => {
    if (state.done || state.finish) return;
    if (binary) {
      if (!state.wanted) {
        state.wanted = true;
        openUpstream();
      }
      if (state.open) sendAudio(data);
      else state.queue.push(data);
      return;
    }
    let message;
    try {
      message = JSON.parse(data);
    } catch {
      return;
    }
    if (message.type === "start") {
      state.start = { mode: message.mode === "command" ? "command" : "dictate", app: appOf(message.app) };
      state.wanted = true;
      openUpstream();
    } else if (message.type === "finish") {
      state.finish = message;
      state.finishedAt = now();
      clearTimeout(state.pause);
      if (message.mode !== "command") speculate(finishApp(message));
      state.wanted = true;
      if (state.open) commitLast();
      else openUpstream();
    } else if (message.type === "cancel") {
      end(null);
    }
  });
  client.on("close", () => {
    state.done = true;
    stopTimers();
    try {
      state.upstream?.close();
    } catch {}
  });

  void prepareSession();
}
