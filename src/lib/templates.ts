import { LIMITS } from "./config";
import type { Db } from "./db";
import { badRequest, forbidden, notFound } from "./errors";
import { isUuid } from "./http";
import { isActiveFolderMember } from "./meetings";
import type { TemplateSection } from "./notes/schema";

export type Template = {
  id: string;
  ownerId: string | null;
  folderId: string | null;
  folderName: string | null;
  name: string;
  context: string;
  sections: TemplateSection[];
  titleKeywords: string[];
  builtin: boolean;
  isDefault: boolean;
  thermometer: boolean;
  meetingCount: number;
};

type TemplateRow = {
  id: string;
  owner_id: string | null;
  folder_id: string | null;
  folder_name: string | null;
  name: string;
  context: string;
  sections: TemplateSection[];
  title_keywords: string[];
  builtin: boolean;
  is_default: boolean;
  thermometer: boolean;
  meeting_count: number;
};

function toTemplate(row: TemplateRow): Template {
  return {
    id: row.id,
    ownerId: row.owner_id,
    folderId: row.folder_id,
    folderName: row.folder_name,
    name: row.name,
    context: row.context,
    sections: Array.isArray(row.sections) ? row.sections : [],
    titleKeywords: row.title_keywords ?? [],
    builtin: row.builtin,
    isDefault: row.is_default,
    thermometer: row.thermometer === true,
    meetingCount: row.meeting_count ?? 0,
  };
}

const TEMPLATE_SELECT = `
  SELECT t.id, t.owner_id, t.folder_id, f.name AS folder_name, t.name, t.context, t.sections,
         t.title_keywords, t.builtin, t.is_default, t.thermometer,
         (SELECT count(*)::int FROM meetings m
           WHERE m.template_id = t.id AND m.owner_id = $1 AND m.deleted_at IS NULL) AS meeting_count
  FROM templates t
  LEFT JOIN folders f ON f.id = t.folder_id`;

const VISIBLE_TEMPLATE_SQL = `t.deleted_at IS NULL AND (
  t.builtin
  OR (t.owner_id = $1 AND t.folder_id IS NULL)
  OR (t.folder_id IS NOT NULL AND EXISTS (
    SELECT 1 FROM folder_members fm JOIN folders mf ON mf.id = fm.folder_id
    WHERE fm.folder_id = t.folder_id AND fm.user_id = $1 AND fm.removed_at IS NULL AND mf.deleted_at IS NULL
  ))
)`;

export async function listTemplatesForUser(db: Db, userId: string): Promise<Template[]> {
  const result = await db.query<TemplateRow>(
    `${TEMPLATE_SELECT} WHERE ${VISIBLE_TEMPLATE_SQL} ORDER BY t.builtin, t.created_at`,
    [userId],
  );
  return result.rows.map(toTemplate);
}

export async function loadTemplateForUser(db: Db, userId: string, templateId: string): Promise<Template | null> {
  if (!isUuid(templateId)) return null;
  const result = await db.query<TemplateRow>(
    `${TEMPLATE_SELECT} WHERE t.id = $2 AND ${VISIBLE_TEMPLATE_SQL}`,
    [userId, templateId],
  );
  const row = result.rows[0];
  return row ? toTemplate(row) : null;
}

export type TemplateDraft = {
  name: string;
  context: string;
  sections: TemplateSection[];
  titleKeywords: string[];
  folderId: string | null;
  thermometer?: boolean;
};

export function parseTemplateDraft(body: Record<string, unknown>): TemplateDraft {
  const name = typeof body.name === "string" ? body.name.trim().slice(0, 80) : "";
  if (!name) throw badRequest("Dê um nome para o modelo.");
  const context =
    typeof body.context === "string" ? body.context.trim().slice(0, LIMITS.templateContextChars) : "";
  const rawSections = Array.isArray(body.sections) ? body.sections.slice(0, LIMITS.templateSections) : [];
  const sections: TemplateSection[] = [];
  for (const raw of rawSections) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const title = typeof record.title === "string" ? record.title.trim().slice(0, 80) : "";
    if (!title) continue;
    const instruction = typeof record.instruction === "string" ? record.instruction.trim().slice(0, 600) : "";
    sections.push({ title, instruction });
  }
  if (sections.length === 0) throw badRequest("O modelo precisa de pelo menos uma seção.");
  const rawKeywords = Array.isArray(body.titleKeywords) ? body.titleKeywords : [];
  const titleKeywords = [
    ...new Set(
      rawKeywords
        .filter((keyword): keyword is string => typeof keyword === "string")
        .map((keyword) => keyword.trim().toLowerCase().slice(0, 40))
        .filter((keyword) => keyword.length > 0),
    ),
  ].slice(0, LIMITS.templateKeywords);
  const folderId = isUuid(body.folderId) ? body.folderId : null;
  return { name, context, sections, titleKeywords, folderId, thermometer: body.thermometer === true };
}

async function assertCanUseFolder(db: Db, userId: string, folderId: string | null): Promise<void> {
  if (folderId && !(await isActiveFolderMember(db, folderId, userId))) {
    throw forbidden("Você não está nesse time.");
  }
}

export async function createTemplate(db: Db, userId: string, draft: TemplateDraft): Promise<string> {
  await assertCanUseFolder(db, userId, draft.folderId);
  const result = await db.query<{ id: string }>(
    `INSERT INTO templates (owner_id, folder_id, name, context, sections, title_keywords, thermometer)
     VALUES ($1, $2, $3, $4, $5::jsonb, $6::text[], $7) RETURNING id`,
    [userId, draft.folderId, draft.name, draft.context, JSON.stringify(draft.sections), draft.titleKeywords, draft.thermometer === true],
  );
  const id = result.rows[0]?.id;
  if (!id) throw new Error("Não consegui criar o modelo.");
  return id;
}

async function loadEditableTemplate(db: Db, userId: string, templateId: string): Promise<Template> {
  const template = await loadTemplateForUser(db, userId, templateId);
  if (!template) throw notFound("Não encontrei esse modelo.");
  if (template.builtin) throw forbidden("Os modelos do ZumZum não mudam. Duplique para ajustar.");
  if (template.ownerId !== userId) throw forbidden("Só quem criou o modelo pode mudar. Duplique para ajustar.");
  return template;
}

export async function updateTemplate(
  db: Db,
  userId: string,
  templateId: string,
  draft: TemplateDraft,
): Promise<void> {
  await loadEditableTemplate(db, userId, templateId);
  await assertCanUseFolder(db, userId, draft.folderId);
  await db.query(
    `UPDATE templates SET name = $2, context = $3, sections = $4::jsonb, title_keywords = $5::text[],
       folder_id = $6, thermometer = $7, updated_at = now()
     WHERE id = $1`,
    [templateId, draft.name, draft.context, JSON.stringify(draft.sections), draft.titleKeywords, draft.folderId, draft.thermometer === true],
  );
}

export async function deleteTemplate(db: Db, userId: string, templateId: string): Promise<void> {
  await loadEditableTemplate(db, userId, templateId);
  await db.query("UPDATE templates SET deleted_at = now(), updated_at = now() WHERE id = $1", [templateId]);
}

export async function duplicateTemplate(db: Db, userId: string, templateId: string): Promise<string> {
  const template = await loadTemplateForUser(db, userId, templateId);
  if (!template) throw notFound("Não encontrei esse modelo.");
  return createTemplate(db, userId, {
    name: `${template.name} (cópia)`.slice(0, 80),
    context: template.context,
    sections: template.sections,
    titleKeywords: [],
    folderId: null,
    thermometer: template.thermometer,
  });
}

function foldText(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "");
}

export function pickTemplate(
  templates: Template[],
  explicitTemplateId: string | null,
  title: string,
  userId: string,
): Template | null {
  if (explicitTemplateId) {
    const explicit = templates.find((template) => template.id === explicitTemplateId);
    if (explicit) return explicit;
  }
  const foldedTitle = foldText(title);
  const rank = (template: Template): number => {
    if (template.ownerId === userId && !template.folderId) return 0;
    if (template.folderId) return 1;
    return 2;
  };
  const byKeyword = templates
    .filter((template) =>
      template.titleKeywords.some((keyword) => keyword && foldedTitle.includes(foldText(keyword))),
    )
    .sort((left, right) => rank(left) - rank(right));
  if (byKeyword[0]) return byKeyword[0];
  return templates.find((template) => template.isDefault) ?? templates.find((template) => template.builtin) ?? null;
}
