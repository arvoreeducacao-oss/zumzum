import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { savePreferences } from "@/lib/preferences";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const BASE = "http://aveia.test";

describe.skipIf(!hasTestDatabase)("the browser gets a single-use transcription token instead of sending audio to the server", () => {
  let database: TestDatabase;
  let liaEmail = "";
  let liaId = "";
  const previousEnv = { ...process.env };
  let requests: { url: string; key: string | null }[] = [];

  const ask = async (email: string, body: unknown) => {
    const { POST } = await import("@/app/api/transcription/token/route");
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (email) headers["x-auth-request-email"] = email;
    return POST(new Request(`${BASE}/api/transcription/token`, { method: "POST", headers, body: JSON.stringify(body) }), { params: Promise.resolve({}) });
  };

  const stubElevenLabs = (status = 200) => {
    requests = [];
    vi.stubGlobal("fetch", async (url: string, init: { headers: Record<string, string> }) => {
      requests.push({ url, key: init.headers["xi-api-key"] ?? null });
      return new Response(JSON.stringify(status === 200 ? { token: "sutkn_teste" } : { detail: "no" }), { status, headers: { "content-type": "application/json" } });
    });
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_TOKEN_KEY;
    delete process.env.ELEVENLABS_KEYTERMS;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    const lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    liaId = lia.id;
    liaEmail = lia.email;
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
    process.env.ELEVENLABS_API_KEY = "chave-falsa";
    stubElevenLabs();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("does not exist while the flag is off and answers only to a signed-in person", async () => {
    process.env.AVEIA_E2E = "off";
    expect((await ask(liaEmail, { mode: "batch", retention: "zero" })).status).toBe(404);
    process.env.AVEIA_E2E = "on";
    expect((await ask("", { mode: "batch", retention: "zero" })).status).toBe(401);
    expect(requests).toHaveLength(0);
  });

  it("hands a batch token with what the app needs to call the provider itself", async () => {
    const response = await ask(liaEmail, { mode: "batch", language: "en", retention: "zero" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      provider: "elevenlabs",
      mode: "batch",
      retention: "zero",
      url: "https://api.elevenlabs.io/v1/speech-to-text?enable_logging=false",
      token: "sutkn_teste",
      model: "scribe_v3",
      language: "en",
      keyterms: [],
      expiresInSeconds: 900,
    });
    expect(requests).toEqual([{ url: "https://api.elevenlabs.io/v1/single-use-token/batch_scribe", key: "chave-falsa" }]);
  });

  it("hands a live session url that cuts on pauses", async () => {
    const response = await ask(liaEmail, { mode: "realtime", language: "Português", retention: "zero" });
    expect(response.status).toBe(200);
    const body = (await response.json()) as { url: string; sampleRate: number; token?: string };
    expect(body.token).toBeUndefined();
    expect(requests).toEqual([{ url: "https://api.elevenlabs.io/v1/single-use-token/realtime_scribe", key: "chave-falsa" }]);
    const url = new URL(body.url);
    expect(url.origin + url.pathname).toBe("wss://api.us.elevenlabs.io/v1/speech-to-text/realtime");
    expect(Object.fromEntries(url.searchParams)).toMatchObject({ token: "sutkn_teste", model_id: "scribe_v3_live", commit_strategy: "vad", language_code: "pt", enable_logging: "false" });
    expect(body.sampleRate).toBe(16000);
  });

  it("refuses an app that does not ask for zero retention, before calling the provider", async () => {
    stubElevenLabs();
    const old = await ask(liaEmail, { mode: "batch" });
    expect(old.status).toBe(426);
    expect(((await old.json()) as { error: string }).error).toBe("update-required");
    expect((await ask(liaEmail, { mode: "realtime", retention: "default" })).status).toBe(426);
    expect(requests).toEqual([]);
  });

  it("says why when it cannot hand a token", async () => {
    expect((await ask(liaEmail, { mode: "file", retention: "zero" })).status).toBe(400);
    delete process.env.ELEVENLABS_API_KEY;
    expect((await ask(liaEmail, { mode: "batch", retention: "zero" })).status).toBe(503);
    process.env.ELEVENLABS_API_KEY = "chave-falsa";
    expect(requests).toHaveLength(0);
    stubElevenLabs(401);
    const refused = await ask(liaEmail, { mode: "batch", retention: "zero" });
    expect(refused.status).toBe(502);
    expect(((await refused.json()) as { error: string }).error).toBe("transcriber-refused");
  });

  it("hands a token to whoever chose the server before, because the server cannot hear a sealed recording", async () => {
    process.env.ELEVENLABS_API_KEY = "chave-falsa";
    stubElevenLabs();
    await savePreferences(database.pool, liaId, { transcriber: "server" });
    const chosen = await ask(liaEmail, { mode: "batch", retention: "zero" });
    await savePreferences(database.pool, liaId, { transcriber: "elevenlabs" });
    expect(chosen.status).toBe(200);
    expect(((await chosen.json()) as { provider: string }).provider).toBe("elevenlabs");
  });
});
