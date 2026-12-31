import { notFound } from "@/lib/errors";
import { appRoute, isUuid, json, readJsonBody } from "@/lib/http";
import { deleteTemplate, parseTemplateDraft, updateTemplate } from "@/lib/templates";

export const dynamic = "force-dynamic";

type Params = { id: string };

export const PUT = appRoute<Params>(async ({ request, user, params, pool }) => {
  if (!isUuid(params.id)) throw notFound("Não encontrei esse modelo.");
  const draft = parseTemplateDraft(await readJsonBody(request));
  await updateTemplate(pool, user.id, params.id, draft);
  return json({ ok: true });
});

export const DELETE = appRoute<Params>(async ({ user, params, pool }) => {
  if (!isUuid(params.id)) throw notFound("Não encontrei esse modelo.");
  await deleteTemplate(pool, user.id, params.id);
  return json({ ok: true });
});
