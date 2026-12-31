import { asSchema } from "ai";
import { LIMITS, notesModelId } from "./config";
import { requireEndToEnd } from "./e2e-keys";
import { glossaryForUser } from "./glossary";
import { json, type AppRouteInput } from "./http";
import { GENERIC_MEETING_TITLES, MAX_SUGGESTED_TITLE_CHARS } from "./meeting-title";
import { NOTES_SYSTEM_PROMPT } from "./notes/prompt";
import { modelOutputSchema, modelOutputWithThermometerSchema } from "./notes/schema";
import { THERMOMETER_PROMPT_RULES } from "./notes/thermometer";
import { listTemplatesForUser } from "./templates";

export const NOTES_MAX_OUTPUT_TOKENS = 16_000;

type JsonSchema = Record<string, unknown>;

function closeObjects(schema: unknown): unknown {
  if (Array.isArray(schema)) return schema.map(closeObjects);
  if (!schema || typeof schema !== "object") return schema;
  const record = Object.fromEntries(Object.entries(schema as Record<string, unknown>).filter(([key]) => key !== "$schema").map(([key, value]) => [key, closeObjects(value)]));
  if (record.type === "object") record.additionalProperties = false;
  return record;
}

export async function notesOutputSchemas(): Promise<{ notes: JsonSchema; notesWithThermometer: JsonSchema }> {
  const [notes, notesWithThermometer] = await Promise.all([asSchema(modelOutputSchema).jsonSchema, asSchema(modelOutputWithThermometerSchema).jsonSchema]);
  return { notes: closeObjects(notes) as JsonSchema, notesWithThermometer: closeObjects(notesWithThermometer) as JsonSchema };
}

export async function notesRecipeHandler({ user, pool }: AppRouteInput<unknown>): Promise<Response> {
  requireEndToEnd(user);
  const [templates, glossary, schemas] = await Promise.all([listTemplatesForUser(pool, user.id), glossaryForUser(pool, user.id), notesOutputSchemas()]);
  return json({
    model: notesModelId(),
    maxOutputTokens: NOTES_MAX_OUTPUT_TOKENS,
    system: NOTES_SYSTEM_PROMPT,
    thermometerRules: THERMOMETER_PROMPT_RULES,
    schemas,
    limits: { transcriptChars: LIMITS.transcriptCharsForModel, titleChars: LIMITS.titleChars, suggestedTitleChars: MAX_SUGGESTED_TITLE_CHARS, prints: LIMITS.screenshotsForNotes },
    genericTitles: GENERIC_MEETING_TITLES,
    templates: templates.map((template) => ({
      id: template.id,
      name: template.name,
      context: template.context,
      sections: template.sections,
      titleKeywords: template.titleKeywords,
      thermometer: template.thermometer,
      personal: template.ownerId === user.id && !template.folderId,
      team: Boolean(template.folderId),
      isDefault: template.isDefault,
      builtin: template.builtin,
    })),
    glossary,
  });
}
