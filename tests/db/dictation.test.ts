import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from "vitest";
import { createDeviceToken } from "@/lib/users";
import { openUserRows } from "../helpers/content";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const BASE = "http://aveia.test";

describe.skipIf(!hasTestDatabase)("ditado pelo app de computador", () => {
  let database: TestDatabase;
  let token = "";
  let extensionToken = "";
  const previousEnv = { ...process.env };

  const dictate = async (fields: Record<string, string>, audio: Blob | null = new Blob([new Uint8Array(4000)], { type: "audio/flac" }), auth = token) => {
    const form = new FormData();
    if (audio) form.set("audio", audio, "ditado.flac");
    for (const [key, value] of Object.entries(fields)) form.set(key, value);
    const { POST } = await import("@/app/api/app/dictation/route");
    return POST(new Request(`${BASE}/api/app/dictation`, { method: "POST", headers: { authorization: `Bearer ${auth}` }, body: form }), { params: Promise.resolve({}) });
  };

  const stubScribe = (text: string) => {
    const calls: FormData[] = [];
    vi.stubGlobal("fetch", async (_url: string, init: { body: FormData }) => {
      calls.push(init.body);
      return new Response(JSON.stringify({ text, words: [] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    return calls;
  };

  const savedDictation = async (id: string) => {
    const row = (await database.pool.query("SELECT user_id, app, raw, text, duration_ms FROM dictations WHERE id = $1", [id])).rows[0];
    return (await openUserRows(database.pool, row.user_id, [row]))[0];
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.ELEVENLABS_API_KEY = "chave-falsa";
    delete process.env.AI_GATEWAY_API_KEY;
    delete process.env.ELEVENLABS_KEYTERMS;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    const lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    token = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    extensionToken = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
    await database.pool.query(
      `UPDATE users SET preferences = preferences || '{"dictation": {"dictionary": ["HubSpot"], "snippets": [{"trigger": "minha agenda", "text": "https://cal.com/lia"}]}}'::jsonb WHERE id = $1`,
      [lia.id],
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    process.env = previousEnv;
    delete (globalThis as GlobalWithPool).aveiaPool;
    await database?.drop();
  });

  it("transcreve, aplica dicionário e atalho sem chave de IA e guarda no histórico", async () => {
    const calls = stubScribe("Atualiza o hubspot e manda minha agenda");
    const response = await dictate({ mode: "dictate", app: "Slack", ms: "4000" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { id: string; text: string; raw: string; mode: string; words: number };
    expect(body).toMatchObject({ text: "Atualiza o HubSpot e manda https://cal.com/lia", raw: "Atualiza o hubspot e manda minha agenda", mode: "dictate" });
    expect(body.words).toBe(6);
    expect(calls[0]?.get("language_code")).toBe("pt");
    const saved = await savedDictation(body.id);
    expect({ app: saved.app, text: saved.text, duration_ms: saved.duration_ms }).toEqual({ app: "Slack", text: body.text, duration_ms: 4000 });
  });

  it("o app lê o histórico com o próprio token e recusa token de extensão", async () => {
    stubScribe("uma frase para o histórico");
    expect((await dictate({ mode: "dictate" })).status).toBe(200);
    const { GET } = await import("@/app/api/app/dictation/history/route");
    const read = (auth: string) => GET(new Request(`${BASE}/api/app/dictation/history`, { headers: { authorization: `Bearer ${auth}` } }), { params: Promise.resolve({}) });
    const answer = await read(token);
    expect(answer.status).toBe(200);
    const body = (await answer.json()) as { dictations: { text: string }[]; stats: { dictations: number } };
    expect(body.dictations.some((entry) => entry.text.includes("uma frase para o histórico"))).toBe(true);
    expect(body.stats.dictations).toBeGreaterThan(0);
    expect((await read(extensionToken)).status).toBe(401);
  });

  it("devolve 422 quando ninguém falou", async () => {
    stubScribe("   ");
    const response = await dictate({ mode: "dictate" });
    expect(response.status).toBe(422);
    expect(await response.json()).toMatchObject({ error: "no-speech" });
  });

  it("modo comando sem chave de IA não cola nada", async () => {
    stubScribe("deixa mais curto");
    const response = await dictate({ mode: "command", selection: "Um texto longo." });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ error: "no-key" });
  });

  it("texto transcrito ao vivo dispensa o áudio e diz quanto cada etapa levou", async () => {
    const calls = stubScribe("não devia ser chamado");
    const response = await dictate({ mode: "dictate", app: "Slack", ms: "3000", text: "Atualiza o hubspot" }, null);
    expect(response.status).toBe(200);
    expect(calls).toHaveLength(0);
    expect(await response.json()).toMatchObject({ text: "Atualiza o HubSpot", raw: "Atualiza o hubspot" });
    expect(response.headers.get("server-timing")).toMatch(/^transcricao;dur=\d+, arrumacao;dur=\d+$/);
  });

  it("abre a sessão ao vivo com uma senha de uso único da ElevenLabs", async () => {
    const requests: { url: string; key: string | null }[] = [];
    vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
      requests.push({ url, key: init.headers["xi-api-key"] ?? null });
      return new Response(JSON.stringify({ token: "sutkn_teste" }), { status: 200, headers: { "content-type": "application/json" } });
    });
    const { POST } = await import("@/app/api/app/dictation/session/route");
    const response = await POST(new Request(`${BASE}/api/app/dictation/session`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ language: "pt" }) }), { params: Promise.resolve({}) });
    expect(response.status).toBe(200);
    const { realtime } = (await response.json()) as { realtime: { url: string; sampleRate: number } };
    expect(requests).toEqual([{ url: "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe", key: "chave-falsa" }]);
    const url = new URL(realtime.url);
    expect(url.origin + url.pathname).toBe("wss://api.us.elevenlabs.io/v1/speech-to-text/realtime");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ token: "sutkn_teste", model_id: "scribe_v3_live", audio_format: "pcm_16000", commit_strategy: "manual", language_code: "pt", enable_logging: "false" });
    expect(realtime.sampleRate).toBe(16000);
  });

  it("a sessão da conexão única corta os trechos nas pausas", async () => {
    vi.stubGlobal("fetch", async () => new Response(JSON.stringify({ token: "sutkn_vad" }), { status: 200, headers: { "content-type": "application/json" } }));
    const { POST } = await import("@/app/api/app/dictation/session/route");
    const response = await POST(new Request(`${BASE}/api/app/dictation/session`, { method: "POST", headers: { authorization: `Bearer ${token}` }, body: JSON.stringify({ language: "pt", commit: "vad" }) }), { params: Promise.resolve({}) });
    const { realtime } = (await response.json()) as { realtime: { url: string } };
    expect(Object.fromEntries(new URL(realtime.url).searchParams)).toMatchObject({ commit_strategy: "vad", vad_silence_threshold_secs: "0.6" });
  });

  it("arruma o texto sem guardar no histórico, para a arrumação adiantada", async () => {
    const before = await database.pool.query("SELECT count(*)::int AS total FROM dictations");
    const { POST } = await import("@/app/api/app/dictation/clean/route");
    const response = await POST(new Request(`${BASE}/api/app/dictation/clean`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ text: "atualiza o hubspot e manda minha agenda", app: "Slack" }) }), { params: Promise.resolve({}) });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ text: "atualiza o HubSpot e manda https://cal.com/lia" });
    const after = await database.pool.query("SELECT count(*)::int AS total FROM dictations");
    expect(after.rows[0].total).toBe(before.rows[0].total);
  });

  it("o texto já arrumado pela conexão única é guardado como veio", async () => {
    const response = await dictate({ mode: "dictate", app: "Slack", ms: "2000", text: "pode marcar amanhã", cleaned: "Pode marcar amanhã." }, null);
    expect(response.status).toBe(200);
    const body = (await response.json()) as { id: string; text: string };
    expect(body.text).toBe("Pode marcar amanhã.");
    const saved = await savedDictation(body.id);
    expect({ raw: saved.raw, text: saved.text }).toEqual({ raw: "pode marcar amanhã", text: "Pode marcar amanhã." });
  });

  it("sem ElevenLabs a sessão ao vivo volta vazia e o app manda o áudio inteiro", async () => {
    const key = process.env.ELEVENLABS_API_KEY;
    delete process.env.ELEVENLABS_API_KEY;
    try {
      const { POST } = await import("@/app/api/app/dictation/session/route");
      const response = await POST(new Request(`${BASE}/api/app/dictation/session`, { method: "POST", headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) });
      expect(await response.json()).toEqual({ realtime: null });
    } finally {
      process.env.ELEVENLABS_API_KEY = key;
    }
  });

  it("recusa pedido sem áudio, token de extensão e áudio grande demais", async () => {
    stubScribe("x");
    expect((await dictate({ mode: "dictate" }, null)).status).toBe(400);
    expect((await dictate({ mode: "dictate" }, undefined, extensionToken)).status).toBe(401);
    expect((await dictate({}, new Blob([new Uint8Array(26 * 1024 * 1024)], { type: "audio/wav" }))).status).toBe(413);
  });
});
