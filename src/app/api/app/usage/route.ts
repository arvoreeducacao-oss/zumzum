import { canSeeUsage } from "@/lib/admin";
import { forbidden } from "@/lib/errors";
import { appTokenRoute, json } from "@/lib/http";
import { loadUsageSummary } from "@/lib/usage/summary";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(async ({ user, pool }) => {
  if (!canSeeUsage(user.email)) throw forbidden("Só quem cuida do custo do ZumZum vê o uso.");
  return json(await loadUsageSummary(pool));
});
