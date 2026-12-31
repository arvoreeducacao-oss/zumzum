import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { createFolder } from "@/lib/folders";
import { addGlossaryTerm } from "@/lib/glossary";
import { NOTES_SYSTEM_PROMPT } from "@/lib/notes/prompt";
import { createTemplate } from "@/lib/templates";
import { createDeviceToken } from "@/lib/users";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

type GlobalWithPool = typeof globalThis & { aveiaPool?: unknown };

const BASE = "http://aveia.test";

type Recipe = {
  model: string;
  system: string;
  thermometerRules: string[];
  schemas: { notes: Record<string, unknown>; notesWithThermometer: Record<string, unknown> };
  genericTitles: string[];
  templates: { name: string; personal: boolean; team: boolean; titleKeywords: string[]; thermometer: boolean }[];
  glossary: { term: string; note: string }[];
};

function everyObjectIsClosed(schema: unknown): boolean {
  if (Array.isArray(schema)) return schema.every(everyObjectIsClosed);
  if (!schema || typeof schema !== "object") return true;
  const record = schema as Record<string, unknown>;
  if (record.type === "object" && record.additionalProperties !== false) return false;
  return Object.values(record).every(everyObjectIsClosed);
}

describe.skipIf(!hasTestDatabase)("the desktop app gets the recipe to write sealed notes itself", () => {
  let database: TestDatabase;
  const tokens = { lia: "", liaExtension: "", rui: "" };
  const previousEnv = { ...process.env };

  const callRoute = async (token: string) => {
    const { GET } = await import("@/app/api/app/e2e/notes/recipe/route");
    return GET(new Request(`${BASE}/api/app/e2e/notes/recipe`, { headers: { authorization: `Bearer ${token}` } }), { params: Promise.resolve({}) });
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    process.env.DATABASE_URL = database.url;
    process.env.ALLOWED_DOMAINS = "exemplo.com";
    delete process.env.AVEIA_DEV_EMAIL;
    delete process.env.AVEIA_NOTES_MODEL;
    delete process.env.AVEIA_E2E_EMAILS;
    (globalThis as GlobalWithPool).aveiaPool = database.pool;
    const lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    const rui = await insertUser(database.pool, "rui.campos@exemplo.com", "Rui Campos");
    tokens.lia = (await createDeviceToken(database.pool, lia.id, "Mac da Lia", "app")).token;
    tokens.liaExtension = (await createDeviceToken(database.pool, lia.id, "Chrome da Lia", "extension")).token;
    tokens.rui = (await createDeviceToken(database.pool, rui.id, "Mac do Rui", "app")).token;
    const team = await createFolder(database.pool, lia.id, "Produto");
    await addGlossaryTerm(database.pool, team, lia, { term: "NorthPad", note: "produto de escrita" });
    await createTemplate(database.pool, lia.id, { name: "Cliente", context: "Conversa com escola.", sections: [{ title: "Pedidos", instruction: "" }], titleKeywords: ["escola"], folderId: null, thermometer: true });
    await createTemplate(database.pool, lia.id, { name: "Daily do time", context: "", sections: [{ title: "Bloqueios", instruction: "" }], titleKeywords: ["daily"], folderId: team });
  });

  beforeEach(() => {
    process.env.AVEIA_E2E = "on";
  });

  afterAll(async () => {
    delete (globalThis as GlobalWithPool).aveiaPool;
    process.env = previousEnv;
    await database.drop();
  });

  it("does not exist while the flag is off and answers only to the app", async () => {
    process.env.AVEIA_E2E = "off";
    expect((await callRoute(tokens.lia)).status).toBe(404);
    process.env.AVEIA_E2E_EMAILS = "lia.moreira@exemplo.com";
    expect((await callRoute(tokens.lia)).status).toBe(200);
    expect((await callRoute(tokens.rui)).status).toBe(404);
    delete process.env.AVEIA_E2E_EMAILS;
    process.env.AVEIA_E2E = "on";
    expect((await callRoute(tokens.liaExtension)).status).toBe(401);
  });

  it("hands the recipe without any meeting content", async () => {
    const response = await callRoute(tokens.lia);
    expect(response.status).toBe(200);
    const recipe = (await response.json()) as Recipe;
    expect(recipe.model).toBe("anthropic/claude-sonnet-5.5");
    expect(recipe.system).toBe(NOTES_SYSTEM_PROMPT);
    expect(recipe.thermometerRules.length).toBeGreaterThan(0);
    expect(recipe.genericTitles).toContain("Reunião no Meet");
    expect(recipe.glossary).toEqual([{ term: "NorthPad", note: "produto de escrita" }]);
    const byName = new Map(recipe.templates.map((template) => [template.name, template]));
    expect(byName.get("Cliente")).toMatchObject({ personal: true, team: false, titleKeywords: ["escola"], thermometer: true });
    expect(byName.get("Daily do time")).toMatchObject({ personal: false, team: true });
    expect(recipe.templates.some((template) => !template.personal && !template.team)).toBe(true);
    const notesSchema = recipe.schemas.notes as { properties: Record<string, unknown> };
    expect(Object.keys(notesSchema.properties)).toEqual(["title", "summary", "sections", "tasks"]);
    expect(Object.keys((recipe.schemas.notesWithThermometer as { properties: Record<string, unknown> }).properties)).toContain("thermometer");
    expect(everyObjectIsClosed(recipe.schemas)).toBe(true);
    expect(JSON.stringify(recipe.schemas)).not.toContain("$schema");
  });
});
