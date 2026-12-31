import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

describe.skipIf(!hasTestDatabase)("receitas da barra de perguntas", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  const previousEnv = { ...process.env };
  const context = { params: Promise.resolve({}) };

  const list = async (email: string | null) => {
    const { GET } = await import("@/app/api/recipes/route");
    return GET(new Request("http://aveia.test/api/recipes", { headers: email ? { "x-auth-request-email": email } : {} }), context);
  };
  const add = async (email: string, body: unknown, extra: Record<string, string> = {}) => {
    const { POST } = await import("@/app/api/recipes/route");
    return POST(new Request("http://aveia.test/api/recipes", { method: "POST", headers: { "x-auth-request-email": email, "content-type": "application/json", ...extra }, body: JSON.stringify(body) }), context);
  };
  const remove = async (email: string, id: string) => {
    const { DELETE } = await import("@/app/api/recipes/[id]/route");
    return DELETE(new Request(`http://aveia.test/api/recipes/${id}`, { method: "DELETE", headers: { "x-auth-request-email": email } }), { params: Promise.resolve({ id }) });
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    await database.pool.query("UPDATE users SET preferences = '{\"transcriber\":\"server\"}'::jsonb WHERE id = $1", [lia.id]);
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("cada pessoa guarda as próprias receitas, sem mexer nas outras preferências", async () => {
    expect((await list(null)).status).toBe(401);
    const created = await add(lia.email, { prompt: "  Quem ficou com o quê?  " });
    expect(created.status).toBe(201);
    const recipe = ((await created.json()) as { recipe: { id: string; title: string; prompt: string } }).recipe;
    expect(recipe).toMatchObject({ title: "Quem ficou com o quê?", prompt: "Quem ficou com o quê?" });
    expect((await add(lia.email, { prompt: "quem ficou com o quê?" })).status).toBe(400);
    expect((await add(lia.email, { prompt: "" })).status).toBe(400);
    expect((await add(lia.email, { prompt: "x".repeat(2001) })).status).toBe(400);
    expect((await add(lia.email, { prompt: "Outra" }, { "sec-fetch-site": "cross-site" })).status).toBe(403);
    const lias = (await (await list(lia.email)).json()) as { builtin: unknown[]; recipes: { id: string }[] };
    expect(lias.builtin.length).toBeGreaterThan(0);
    expect(lias.recipes.map((entry) => entry.id)).toEqual([recipe.id]);
    const caios = (await (await list(caio.email)).json()) as { recipes: unknown[] };
    expect(caios.recipes).toEqual([]);
    expect((await remove(caio.email, recipe.id)).status).toBe(404);
    const row = await database.pool.query("SELECT preferences FROM users WHERE id = $1", [lia.id]);
    expect(row.rows[0].preferences.transcriber).toBe("server");
    expect((await remove(lia.email, recipe.id)).status).toBe(200);
    expect(((await (await list(lia.email)).json()) as { recipes: unknown[] }).recipes).toEqual([]);
  });

  it("até 20 receitas por pessoa", async () => {
    for (let index = 0; index < 20; index += 1) expect((await add(caio.email, { prompt: `pergunta ${index}` })).status).toBe(201);
    expect((await add(caio.email, { prompt: "a vigésima primeira" })).status).toBe(400);
  });
});
