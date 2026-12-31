import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createFolder } from "@/lib/folders";
import { addGlossaryTerm } from "@/lib/glossary";
import { savePreferences } from "@/lib/preferences";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const BASE = "http://aveia.test";

describe.skipIf(!hasTestDatabase)("the desktop app gets one fixed key for each provider", () => {
  let database: TestDatabase;
  const tokens = { lia: "", liaExtension: "", rui: "" };
  let liaId = "";
  const previousEnv = { ...process.env };
  const outbound = vi.fn();

  const askKeys = async (token: string, body: unknown) => {
    const { POST } = await import("@/app/api/app/e2e/keys/route");
    return POST(new Request(`${BASE}/api/app/e2e/keys`, { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify(body) }), { params: Promise.resolve({}) });
  };

  const askRecipe = async (token: string) => {
    const { GET } = await import("@/app/api/app/e2e/transcription/recipe/route");
    return GET(new Request(`${BASE}/api/app/e2e/transcription/recipe`, { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) });
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_E2E_EMAILS;
    delete process.env.ELEVENLABS_MODEL;
    delete process.env.ELEVENLABS_API_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    const lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    const rui = await insertUser(database.pool, "rui.campos@exemplo.com", "Rui Campos");
    liaId = lia.id;
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia", "extension")).token;
    tokens.rui = (await createDeviceToken(database.pool, rui.id, "Mac do Rui", "app")).token;
    const team = await createFolder(database.pool, lia.id, "Produto");
    await addGlossaryTerm(database.pool, team, lia, { term: "NorthPad", note: "produto de escrita" });
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
    process.env.ELEVENLABS_APP_API_KEY = "fake-transcription-app-key";
    process.env.AI_GATEWAY_API_KEY_NOTES_APP = "fake-notes-app-key";
    delete process.env.ELEVENLABS_KEYTERMS;
    outbound.mockReset();
    vi.stubGlobal("fetch", outbound);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("does not exist while the flag is off and answers only to the app", async () => {
    process.env.AVEIA_E2E = "off";
    expect((await askKeys(tokens.lia, { retention: "zero" })).status).toBe(404);
    expect((await askRecipe(tokens.lia)).status).toBe(404);
    process.env.AVEIA_E2E_EMAILS = "lia.moreira@exemplo.com";
    expect((await askKeys(tokens.lia, { retention: "zero" })).status).toBe(200);
    expect((await askKeys(tokens.rui, { retention: "zero" })).status).toBe(404);
    delete process.env.AVEIA_E2E_EMAILS;
    process.env.AVEIA_E2E = "on";
    expect((await askKeys(tokens.liaExtension, { retention: "zero" })).status).toBe(401);
    expect((await askRecipe(tokens.liaExtension)).status).toBe(401);
  });

  it("hands both keys without calling any provider", async () => {
    const response = await askKeys(tokens.lia, { retention: "zero" });
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toEqual({
      retention: "zero",
      transcription: { provider: "elevenlabs", apiKey: "fake-transcription-app-key" },
      notes: { provider: "ai-gateway", baseUrl: "https://ai-gateway.vercel.sh/v1", apiKey: "fake-notes-app-key" },
    });
    expect(outbound).not.toHaveBeenCalled();
  });

  it("refuses an app that does not ask for zero retention", async () => {
    const old = await askKeys(tokens.lia, {});
    expect(old.status).toBe(426);
    expect(((await old.json()) as { error: string }).error).toBe("update-required");
    expect((await askKeys(tokens.lia, { retention: "default" })).status).toBe(426);
  });

  it("says the keys are not configured when either one is missing", async () => {
    delete process.env.ELEVENLABS_APP_API_KEY;
    const withoutTranscription = await askKeys(tokens.lia, { retention: "zero" });
    expect(withoutTranscription.status).toBe(503);
    expect(((await withoutTranscription.json()) as { error: string }).error).toBe("app-keys-unavailable");
    process.env.ELEVENLABS_APP_API_KEY = "fake-transcription-app-key";
    process.env.AI_GATEWAY_API_KEY_NOTES_APP = " ";
    expect((await askKeys(tokens.lia, { retention: "zero" })).status).toBe(503);
  });

  it("hands the transcription recipe with the model and the glossary terms, without any key", async () => {
    const plain = await askRecipe(tokens.lia);
    expect(plain.status).toBe(200);
    expect(await plain.json()).toEqual({ provider: "elevenlabs", retention: "zero", model: "scribe_v3", keyterms: [] });
    process.env.ELEVENLABS_KEYTERMS = "1";
    process.env.ELEVENLABS_MODEL = "scribe_v4";
    const withTerms = await askRecipe(tokens.lia);
    const body = await withTerms.json();
    delete process.env.ELEVENLABS_MODEL;
    expect(body).toEqual({ provider: "elevenlabs", retention: "zero", model: "scribe_v4", keyterms: ["NorthPad"] });
    expect(JSON.stringify(body)).not.toContain("fake-transcription-app-key");
    expect(outbound).not.toHaveBeenCalled();
  });

  it("hands the recipe to whoever chose the server before, because the server cannot hear a sealed recording", async () => {
    await savePreferences(database.pool, liaId, { transcriber: "server" });
    const chosen = await askRecipe(tokens.lia);
    await savePreferences(database.pool, liaId, { transcriber: "elevenlabs" });
    expect(chosen.status).toBe(200);
    expect(((await chosen.json()) as { provider: string }).provider).toBe("elevenlabs");
  });
});
