import { appRoute, json, readJsonBody } from "@/lib/http";
import { createTemplate, listTemplatesForUser, parseTemplateDraft } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = appRoute(async ({ user, pool }) => json({ templates: await listTemplatesForUser(pool, user.id) }));

export const POST = appRoute(async ({ request, user, pool }) => {
  const draft = parseTemplateDraft(await readJsonBody(request));
  const id = await createTemplate(pool, user.id, draft);
  return json({ id }, { status: 201 });
});
