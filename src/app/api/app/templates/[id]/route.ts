import { notFound } from "@/lib/errors";
import { appTokenRoute, isUuid, json, readJsonBody } from "@/lib/http";
import { deleteTemplate, parseTemplateDraft, updateTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const PUT = appTokenRoute<Params>(async ({ request, user, params, pool }) => {
  if (!isUuid(params.id)) throw notFound("Não encontrei esse modelo.");
  const draft = parseTemplateDraft(await readJsonBody(request));
  await updateTemplate(pool, user.id, params.id, draft);
  return json({ ok: true });
});

export const DELETE = appTokenRoute<Params>(async ({ user, params, pool }) => {
  if (!isUuid(params.id)) throw notFound("Não encontrei esse modelo.");
  await deleteTemplate(pool, user.id, params.id);
  return json({ ok: true });
});
