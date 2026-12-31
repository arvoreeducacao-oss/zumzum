import { randomBytes } from "node:crypto";
import type { Pool } from "pg";
import { LIMITS } from "./config";
import { badRequest, notFound } from "./errors";

export type Recipe = { id: string; title: string; prompt: string; builtin?: boolean };

export const RECIPE_LIMITS = { perUser: 20, titleChars: 60 } as const;

const RECIPE_ID_PATTERN = /^[0-9a-f]{12}$/;

export const BUILTIN_RECIPES: Recipe[] = [
  { id: "padrao-faltou", title: "Para quem faltou", prompt: "Escreva um resumo curto para quem faltou: o que foi decidido, o que mudou e o que esperam dessa pessoa.", builtin: true },
  { id: "padrao-proximos", title: "Próximos passos por pessoa", prompt: "Liste os próximos passos agrupados por pessoa, com o prazo quando ele foi dito.", builtin: true },
  { id: "padrao-riscos", title: "Riscos e dúvidas", prompt: "Quais riscos, bloqueios ou dúvidas ficaram em aberto? Diga quem levantou cada um.", builtin: true },
];

function clean(value: unknown, max: number): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, max) : "";
}

export function parseRecipes(raw: unknown): Recipe[] {
  const record = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  if (!Array.isArray(record.recipes)) return [];
  const recipes: Recipe[] = [];
  for (const entry of record.recipes) {
    if (!entry || typeof entry !== "object") continue;
    const item = entry as Record<string, unknown>;
    const id = typeof item.id === "string" && RECIPE_ID_PATTERN.test(item.id) ? item.id : "";
    const prompt = clean(item.prompt, LIMITS.questionChars);
    const title = clean(item.title, RECIPE_LIMITS.titleChars) || prompt.slice(0, RECIPE_LIMITS.titleChars);
    if (id && prompt) recipes.push({ id, title, prompt });
    if (recipes.length >= RECIPE_LIMITS.perUser) break;
  }
  return recipes;
}

export async function loadRecipes(pool: Pool, userId: string): Promise<Recipe[]> {
  const result = await pool.query<{ preferences: unknown }>("SELECT preferences FROM users WHERE id = $1", [userId]);
  return parseRecipes(result.rows[0]?.preferences);
}

async function saveRecipes(pool: Pool, userId: string, recipes: Recipe[]): Promise<void> {
  await pool.query("UPDATE users SET preferences = jsonb_set(preferences, '{recipes}', $2::jsonb) WHERE id = $1", [userId, JSON.stringify(recipes)]);
}

export async function addRecipe(pool: Pool, userId: string, input: { title: unknown; prompt: unknown }): Promise<Recipe> {
  const prompt = clean(input.prompt, LIMITS.questionChars + 1);
  if (!prompt) throw badRequest("Escreva a pergunta da receita.");
  if (prompt.length > LIMITS.questionChars) throw badRequest("A pergunta ficou longa demais.");
  const title = clean(input.title, RECIPE_LIMITS.titleChars) || prompt.slice(0, RECIPE_LIMITS.titleChars);
  const recipes = await loadRecipes(pool, userId);
  if (recipes.some((recipe) => recipe.prompt.toLowerCase() === prompt.toLowerCase())) throw badRequest("Essa receita já está salva.");
  if (recipes.length >= RECIPE_LIMITS.perUser) throw badRequest(`Você pode guardar até ${RECIPE_LIMITS.perUser} receitas. Tire uma antes.`);
  const recipe = { id: randomBytes(6).toString("hex"), title, prompt };
  await saveRecipes(pool, userId, [...recipes, recipe]);
  return recipe;
}

export async function removeRecipe(pool: Pool, userId: string, recipeId: string): Promise<void> {
  const recipes = await loadRecipes(pool, userId);
  if (!recipes.some((recipe) => recipe.id === recipeId)) throw notFound("Essa receita não está mais salva.");
  await saveRecipes(pool, userId, recipes.filter((recipe) => recipe.id !== recipeId));
}
