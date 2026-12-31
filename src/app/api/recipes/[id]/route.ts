import { appRoute, json } from "@/lib/http";
import { removeRecipe } from "@/lib/recipes";

export const dynamic = "force-dynamic";

export const DELETE = appRoute<{ id: string }>(async ({ user, params, pool }) => {
  await removeRecipe(pool, user.id, params.id);
  return json({ ok: true });
});
