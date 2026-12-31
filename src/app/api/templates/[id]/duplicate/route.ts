import { notFound } from "@/lib/errors";
import { appRoute, isUuid, json } from "@/lib/http";
import { duplicateTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const POST = appRoute<{ id: string }>(async ({ user, params, pool }) => {
  if (!isUuid(params.id)) throw notFound("Não encontrei esse modelo.");
  const id = await duplicateTemplate(pool, user.id, params.id);
  return json({ id }, { status: 201 });
});
