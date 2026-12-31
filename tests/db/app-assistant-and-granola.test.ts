import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { saveGranolaLogin, startGranolaCopy } from "@/lib/granola/imports";
import { hasDismissedGranolaNotice } from "@/lib/preferences";
import { createDeviceToken, listDevices } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };
type Person = { id: string; email: string; name: string };
type Handler = (request: Request, context: { params: Promise<Record<string, string>> }) => Promise<Response>;
type TokenEntry = { id: string; label: string; oauthClient: string | null };
type AppGranola = {
  import: { state: string } | null;
  counts: unknown;
  available: boolean;
  notice: { kind: string } | null;
};

const BASE = "http://aveia.test";

const MODULES = {
  assistants: () => import("@/app/api/app/assistant-tokens/route"),
  assistant: () => import("@/app/api/app/assistant-tokens/[id]/route"),
  granola: () => import("@/app/api/app/granola/route"),
  preview: () => import("@/app/api/app/granola/preview/route"),
  copy: () => import("@/app/api/app/granola/copy/route"),
  stop: () => import("@/app/api/app/granola/stop/route"),
  continue: () => import("@/app/api/app/granola/continue/route"),
  remove: () => import("@/app/api/app/granola/remove/route"),
  notice: () => import("@/app/api/app/granola/notice/route"),
} as const;

async function call(name: keyof typeof MODULES, method: string, token: string, options: { body?: unknown; params?: Record<string, string> } = {}): Promise<Response> {
  const handler = ((await MODULES[name]()) as Record<string, unknown>)[method] as Handler | undefined;
  if (!handler) throw new Error(`${name} does not export ${method}`);
  const init: RequestInit = { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" } };
  if (options.body !== undefined) init.body = JSON.stringify(options.body);
  return handler(new Request(`${BASE}/api/app/x`, init), { params: Promise.resolve(options.params ?? {}) });
}

describe.skipIf(!hasTestDatabase)("the desktop app runs the AI assistant and the Granola copy in part 9d", () => {
  let database: TestDatabase;
  let lia: Person;
  let caio: Person;
  const tokens = { lia: "", caio: "", liaExtension: "" };
  const previousEnv = { ...process.env };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    process.env.AVEIA_ADMIN_EMAILS = "admin.aveia@exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_PUBLIC_URL;
    delete process.env.AVEIA_TOKEN_KEY;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.caio = (await createDeviceToken(database.pool, caio.id, "Mac do Caio", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia")).token;
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("answers only to the app token", async () => {
    for (const [name, method] of [
      ["assistants", "GET"],
      ["assistants", "POST"],
      ["granola", "GET"],
      ["stop", "POST"],
      ["notice", "POST"],
    ] as const) {
      expect((await call(name, method, "not-a-token")).status).toBe(401);
      expect((await call(name, method, tokens.liaExtension)).status).toBe(401);
    }
  });

  it("lists the assistants with the server address, creates one and shows the token once", async () => {
    const empty = await call("assistants", "GET", tokens.lia);
    expect(empty.status).toBe(200);
    expect(await empty.json()).toEqual({ tokens: [], endpoint: `${BASE}/api/mcp` });

    const created = await call("assistants", "POST", tokens.lia, { body: { label: "  Codex no notebook  " } });
    expect(created.status).toBe(201);
    const body = (await created.json()) as { token: string; entry: TokenEntry };
    expect(body.token.length).toBeGreaterThan(20);
    expect(body.entry).toMatchObject({ label: "Codex no notebook", oauthClient: null });

    const listed = (await (await call("assistants", "GET", tokens.lia)).json()) as { tokens: TokenEntry[] };
    expect(listed.tokens.map((entry) => entry.id)).toEqual([body.entry.id]);
    expect(JSON.stringify(listed)).not.toContain(body.token);

    const unnamed = (await (await call("assistants", "POST", tokens.lia, { body: {} })).json()) as { entry: TokenEntry };
    expect(unnamed.entry.label).toBe("Assistente");
  });

  it("revokes only the person's own assistant", async () => {
    const created = (await (await call("assistants", "POST", tokens.lia, { body: { label: "Cursor" } })).json()) as { entry: TokenEntry };
    expect((await call("assistant", "DELETE", tokens.caio, { params: { id: created.entry.id } })).status).toBe(404);
    expect((await call("assistant", "DELETE", tokens.lia, { params: { id: "not-a-uuid" } })).status).toBe(404);
    expect((await call("assistant", "DELETE", tokens.lia, { params: { id: created.entry.id } })).status).toBe(200);
    expect((await listDevices(database.pool, lia.id, "mcp")).map((entry) => entry.id)).not.toContain(created.entry.id);
    expect((await call("assistant", "DELETE", tokens.lia, { params: { id: created.entry.id } })).status).toBe(404);
  });

  it("says the copy is off without the server key, and hides the home notice", async () => {
    const response = await call("granola", "GET", tokens.lia);
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ import: null, counts: null, available: false, notice: null });
    expect((await call("copy", "POST", tokens.lia, { body: { folderIds: ["f-1"] } })).status).toBe(503);
  });

  it("invites to copy on the home page until the person dismisses it", async () => {
    process.env.AVEIA_TOKEN_KEY = randomBytes(32).toString("base64");
    try {
      const before = (await (await call("granola", "GET", tokens.caio)).json()) as AppGranola;
      expect(before).toMatchObject({ import: null, available: true, notice: { kind: "invite" } });
      expect((await call("notice", "POST", tokens.caio)).status).toBe(200);
      expect(await hasDismissedGranolaNotice(database.pool, caio.id)).toBe(true);
      const after = (await (await call("granola", "GET", tokens.caio)).json()) as AppGranola;
      expect(after.notice).toBeNull();
    } finally {
      delete process.env.AVEIA_TOKEN_KEY;
    }
  });

  it("asks for the Granola login before the preview, stops a copy and refuses to remove while copying", async () => {
    process.env.AVEIA_TOKEN_KEY = randomBytes(32).toString("base64");
    try {
      expect((await call("preview", "GET", tokens.lia)).status).toBe(409);
      await saveGranolaLogin(database.pool, lia.id, "lia@granola.exemplo.com", "sealed-token");
      await startGranolaCopy(database.pool, lia.id, { folderIds: ["f-1"], includeUnfiled: false, includeTemplates: false });
      expect((await call("remove", "POST", tokens.lia)).status).toBe(409);
      expect((await call("stop", "POST", tokens.lia)).status).toBe(200);
      const stopped = (await (await call("granola", "GET", tokens.lia)).json()) as AppGranola;
      expect(stopped.import?.state).toBe("stopped");
      expect((await call("granola", "GET", tokens.caio)).status).toBe(200);
      expect(((await (await call("granola", "GET", tokens.caio)).json()) as AppGranola).import).toBeNull();
    } finally {
      delete process.env.AVEIA_TOKEN_KEY;
    }
  });
});
