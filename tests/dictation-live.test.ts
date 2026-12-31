import { EventEmitter } from "node:events";
import { describe, expect, it, vi } from "vitest";
import { languageFrom, runLiveDictation, wordsOf } from "../scripts/lib/dictation-live.mjs";

class FakeClient extends EventEmitter {
  sent: Record<string, unknown>[] = [];
  closed = false;
  send(data: string) {
    this.sent.push(JSON.parse(data));
  }
  close() {
    this.closed = true;
  }
  ping() {}
}

class FakeUpstream {
  static last: FakeUpstream | null = null;
  static opened = 0;
  sent: { commit: boolean; audio: string }[] = [];
  listeners: Record<string, ((event: { data?: string }) => void)[]> = {};
  constructor(public url: string) {
    FakeUpstream.last = this;
    FakeUpstream.opened += 1;
  }
  addEventListener(kind: string, listener: (event: { data?: string }) => void) {
    (this.listeners[kind] ??= []).push(listener);
  }
  emit(kind: string, data?: Record<string, unknown>) {
    for (const listener of this.listeners[kind] ?? []) listener({ data: data ? JSON.stringify(data) : undefined });
  }
  send(data: string) {
    const message = JSON.parse(data);
    this.sent.push({ commit: message.commit, audio: message.audio_base_64 });
  }
  close() {}
}

function fakeServer(options: { realtime?: boolean } = {}) {
  const calls: { path: string; body: unknown }[] = [];
  const fetchImpl = vi.fn(async (url: string, init: { body: unknown }) => {
    const path = new URL(url).pathname;
    const body = init.body instanceof FormData ? Object.fromEntries(init.body.entries()) : JSON.parse(String(init.body));
    calls.push({ path, body });
    if (path.endsWith("/session")) return Response.json({ realtime: options.realtime === false ? null : { url: "wss://eleven.test/realtime?token=x", sampleRate: 16000 } });
    if (path.endsWith("/clean")) return Response.json({ text: `${(body as { text: string }).text}.` });
    return Response.json({ id: "d1", text: (body as { cleaned?: string; text: string }).cleaned ?? `${(body as { text: string }).text}!`, raw: (body as { text: string }).text, mode: "dictate", words: 3 });
  });
  return { calls, fetchImpl };
}

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

function start(server: ReturnType<typeof fakeServer>) {
  const client = new FakeClient();
  runLiveDictation({ client, authorization: "Bearer t", language: "pt", appOrigin: "http://app", fetchImpl: server.fetchImpl as unknown as typeof fetch, WebSocketImpl: FakeUpstream as unknown as typeof WebSocket, log: { warn() {}, log() {} } as unknown as Console });
  return client;
}

describe("ditado ao vivo numa conexão só", () => {
  it("lê o idioma do endereço e cai no português", () => {
    expect(languageFrom("/api/app/dictation/live?language=en")).toBe("en");
    expect(languageFrom("/api/app/dictation/live?language=xx1")).toBe("pt");
  });

  it("guarda o áudio até a ElevenLabs abrir e usa a arrumação adiantada quando nada mudou depois da pausa", async () => {
    const server = fakeServer();
    const client = start(server);
    client.emit("message", JSON.stringify({ type: "start", mode: "dictate", app: "Slack" }), false);
    client.emit("message", Buffer.alloc(3200, 1), true);
    await flush();
    const upstream = FakeUpstream.last!;
    expect(upstream.url).toBe("wss://eleven.test/realtime?token=x");
    expect(server.calls[0]).toEqual({ path: "/api/app/dictation/session", body: { language: "pt", commit: "vad" } });
    upstream.emit("open");
    expect(upstream.sent).toHaveLength(1);
    upstream.emit("message", { message_type: "committed_transcript", text: "pode marcar amanhã" });
    await flush();
    await flush();
    client.emit("message", JSON.stringify({ type: "finish", mode: "dictate", app: "Slack", ms: 2000 }), false);
    expect(upstream.sent.at(-1)?.commit).toBe(true);
    upstream.emit("message", { message_type: "committed_transcript", text: "" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const final = server.calls.find((call) => call.path === "/api/app/dictation");
    expect(final?.body).toMatchObject({ text: "pode marcar amanhã", cleaned: "pode marcar amanhã.", mode: "dictate", app: "Slack", ms: "2000" });
    expect(client.sent.at(-1)).toMatchObject({ type: "done", text: "pode marcar amanhã.", timing: { early: true } });
    expect(client.closed).toBe(true);
  });

  it("arruma no fim quando a pessoa falou mais depois da última pausa", async () => {
    const server = fakeServer();
    const client = start(server);
    client.emit("message", JSON.stringify({ type: "start", mode: "dictate", app: "Slack" }), false);
    await flush();
    const upstream = FakeUpstream.last!;
    upstream.emit("open");
    upstream.emit("message", { message_type: "committed_transcript", text: "pode marcar" });
    await flush();
    await flush();
    client.emit("message", JSON.stringify({ type: "finish", mode: "dictate", app: "Slack", ms: 3000 }), false);
    upstream.emit("message", { message_type: "committed_transcript", text: "amanhã cedo" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    const final = server.calls.find((call) => call.path === "/api/app/dictation");
    expect(final?.body).toMatchObject({ text: "pode marcar amanhã cedo" });
    expect((final?.body as Record<string, unknown>).cleaned).toBeUndefined();
    expect(client.sent.at(-1)).toMatchObject({ type: "done", text: "pode marcar amanhã cedo!", timing: { early: false } });
  });

  it("sem transcrição ao vivo no servidor, avisa o app para mandar o áudio inteiro", async () => {
    const server = fakeServer({ realtime: false });
    const client = start(server);
    await flush();
    await flush();
    expect(client.sent).toEqual([{ type: "fallback", reason: "no-realtime" }]);
    expect(client.closed).toBe(true);
  });

  it("se a ElevenLabs cair antes de soltar, o app manda o áudio inteiro", async () => {
    const server = fakeServer();
    const client = start(server);
    client.emit("message", JSON.stringify({ type: "start", mode: "dictate", app: "Slack" }), false);
    await flush();
    FakeUpstream.last!.emit("open");
    FakeUpstream.last!.emit("close");
    expect(client.sent.at(-1)).toMatchObject({ type: "fallback", reason: "upstream-closed" });
  });

  it("se o último trecho não fechar a tempo, usa o que já tinha sido ouvido", async () => {
    vi.useFakeTimers();
    try {
      const server = fakeServer();
      const client = start(server);
      client.emit("message", JSON.stringify({ type: "start", mode: "dictate", app: "Slack" }), false);
      await vi.advanceTimersByTimeAsync(0);
      const upstream = FakeUpstream.last!;
      upstream.emit("open");
      upstream.emit("message", { message_type: "partial_transcript", text: "manda o link" });
      client.emit("message", JSON.stringify({ type: "finish", mode: "dictate", app: "Slack", ms: 1500 }), false);
      await vi.advanceTimersByTimeAsync(2600);
      const final = server.calls.find((call) => call.path === "/api/app/dictation");
      expect(final?.body).toMatchObject({ text: "manda o link" });
      expect(client.sent.at(-1)).toMatchObject({ type: "done" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("compara o texto ouvido pelas palavras, sem pontuação nem maiúsculas", () => {
    expect(wordsOf("Pode marcar, amanhã às 10h?")).toBe(wordsOf("pode marcar amanhã às 10h"));
    expect(wordsOf("manda pra A2B")).not.toBe(wordsOf("manda pra A2B hoje"));
  });

  it("só abre a ElevenLabs quando o ditado começa, e a conexão pode ficar aberta esperando", async () => {
    const server = fakeServer();
    const opened = FakeUpstream.opened;
    const client = start(server);
    await flush();
    await flush();
    expect(server.calls.map((call) => call.path)).toEqual(["/api/app/dictation/session"]);
    expect(FakeUpstream.opened).toBe(opened);
    client.emit("message", JSON.stringify({ type: "start", mode: "dictate", app: "Slack" }), false);
    expect(FakeUpstream.opened).toBe(opened + 1);
    expect(client.sent).toEqual([]);
  });

  it("arruma o que ouviu quando a fala para, sem esperar a ElevenLabs fechar o trecho", async () => {
    vi.useFakeTimers();
    try {
      const server = fakeServer();
      const client = start(server);
      client.emit("message", JSON.stringify({ type: "start", mode: "dictate", app: "Slack" }), false);
      await vi.advanceTimersByTimeAsync(0);
      const upstream = FakeUpstream.last!;
      upstream.emit("open");
      upstream.emit("message", { message_type: "partial_transcript", text: "pode marcar" });
      upstream.emit("message", { message_type: "partial_transcript", text: "pode marcar amanhã" });
      await vi.advanceTimersByTimeAsync(100);
      upstream.emit("message", { message_type: "partial_transcript", text: "pode marcar amanhã" });
      await vi.advanceTimersByTimeAsync(250);
      const cleans = () => server.calls.filter((call) => call.path === "/api/app/dictation/clean").map((call) => call.body);
      expect(cleans()).toEqual([{ text: "pode marcar amanhã", app: "Slack" }]);
      client.emit("message", JSON.stringify({ type: "finish", mode: "dictate", app: "Slack", ms: 2000 }), false);
      upstream.emit("message", { message_type: "committed_transcript", text: "Pode marcar amanhã." });
      await vi.advanceTimersByTimeAsync(200);
      expect(cleans()).toHaveLength(1);
      const final = server.calls.find((call) => call.path === "/api/app/dictation");
      expect(final?.body).toMatchObject({ text: "Pode marcar amanhã.", cleaned: "pode marcar amanhã." });
      expect(client.sent.at(-1)).toMatchObject({ type: "done", timing: { early: true } });
    } finally {
      vi.useRealTimers();
    }
  });

  it("ao soltar, já arruma o que ouviu enquanto a ElevenLabs fecha o último trecho", async () => {
    const server = fakeServer();
    const client = start(server);
    client.emit("message", JSON.stringify({ type: "start", mode: "dictate", app: "Slack" }), false);
    await flush();
    const upstream = FakeUpstream.last!;
    upstream.emit("open");
    upstream.emit("message", { message_type: "partial_transcript", text: "manda o relatório" });
    client.emit("message", JSON.stringify({ type: "finish", mode: "dictate", app: "Slack", ms: 1800 }), false);
    expect(server.calls.filter((call) => call.path === "/api/app/dictation/clean").map((call) => call.body)).toEqual([{ text: "manda o relatório", app: "Slack" }]);
    upstream.emit("message", { message_type: "committed_transcript", text: "manda o relatório" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(client.sent.at(-1)).toMatchObject({ type: "done", text: "manda o relatório.", timing: { early: true } });
  });

  it("no modo comando não arruma antes", async () => {
    const server = fakeServer();
    const client = start(server);
    client.emit("message", JSON.stringify({ type: "start", mode: "dictate", app: "Slack" }), false);
    await flush();
    const upstream = FakeUpstream.last!;
    upstream.emit("open");
    upstream.emit("message", { message_type: "partial_transcript", text: "traduz para inglês" });
    client.emit("message", JSON.stringify({ type: "finish", mode: "command", app: "Slack", ms: 1500, selection: "oi" }), false);
    upstream.emit("message", { message_type: "committed_transcript", text: "traduz para inglês" });
    await new Promise((resolve) => setTimeout(resolve, 200));
    expect(server.calls.some((call) => call.path === "/api/app/dictation/clean")).toBe(false);
    const final = server.calls.find((call) => call.path === "/api/app/dictation");
    expect(final?.body).toMatchObject({ mode: "command", selection: "oi" });
    expect((final?.body as Record<string, unknown>).cleaned).toBeUndefined();
  });
});
