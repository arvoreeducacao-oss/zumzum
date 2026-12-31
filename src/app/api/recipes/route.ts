import { appRoute, json, readJsonBody } from "@/lib/http";
import { addRecipe, BUILTIN_RECIPES, loadRecipes } from "@/lib/recipes";

export const dynamic = "force-dynamic";

export const GET = appRoute(async ({ user, pool }) => json({ builtin: BUILTIN_RECIPES, recipes: await loadRecipes(pool, user.id) }));

export const POST = appRoute(async ({ request, user, pool }) => {
  const body = await readJsonBody(request);
  return json({ recipe: await addRecipe(pool, user.id, { title: body.title, prompt: body.prompt }) }, { status: 201 });
});
