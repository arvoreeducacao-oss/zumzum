import { appTokenRoute, json, readJsonBody } from "@/lib/http";
import { loadSidebar } from "@/lib/meetings";
import { granolaTemplateIds } from "@/lib/preferences";
import { createTemplate, listTemplatesForUser, parseTemplateDraft } from "@/lib/templates";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(async ({ user, pool }) => {
  const [templates, sidebar, granolaIds] = await Promise.all([
    listTemplatesForUser(pool, user.id),
    loadSidebar(pool, { id: user.id, email: user.email }),
    granolaTemplateIds(pool, user.id),
  ]);
  const fromGranola = new Set(granolaIds);
  return json({
    templates: templates.map((template) => ({
      id: template.id,
      name: template.name,
      folderId: template.folderId,
      folderName: template.folderName,
      builtin: template.builtin,
      isDefault: template.isDefault,
      thermometer: template.thermometer,
      sections: template.sections,
      context: template.context,
      titleKeywords: template.titleKeywords,
      meetingCount: template.meetingCount,
      editable: !template.builtin && template.ownerId === user.id,
      fromGranola: fromGranola.has(template.id),
    })),
    folders: sidebar.folders.filter((folder) => folder.isMember).map((folder) => ({ id: folder.id, name: folder.name })),
  });
});

export const POST = appTokenRoute(async ({ request, user, pool }) => {
  const draft = parseTemplateDraft(await readJsonBody(request));
  const id = await createTemplate(pool, user.id, draft);
  return json({ id }, { status: 201 });
});
