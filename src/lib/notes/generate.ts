import type { Pool } from "pg";
import { countPendingChunks } from "../chunks";
import { glossaryForUser } from "../glossary";
import { type AiCredential, byokProviderOptions, loadAiCredential, recordByokOutcome } from "../ai-keys";
import { hasGatewayKey, LIMITS, notesModelId } from "../config";
import { cipherOfMeeting } from "../content";
import { getPool } from "../db";
import {
  listTranscriptLines,
  loadMeetingWithoutAccessCheck,
  loadNote,
  markSummarizing,
  renewSummarizing,
  saveGeneratedNotes,
  setMeetingState,
} from "../meetings";
import { screenshotsForModel } from "../screenshots";
import { isSealedMeeting } from "../sealed-guard";
import { trackSummaryRun } from "../summary-runs";
import { forwardMeetingTranscriptSoon } from "../colmeia";
import { listTemplatesForUser, pickTemplate, type Template } from "../templates";
import { buildNotesPrompt, NOTES_SYSTEM_PROMPT } from "./prompt";
import { isGenericMeetingTitle } from "../meeting-title";
import { announceSummaryReady, awaitsFirstSummary } from "../phone-notices";
import { modelOutputSchema, modelOutputWithThermometerSchema, parseGeneratedNotes, suggestedTitleOf, type GeneratedNotes, type TemplateSection } from "./schema";

export type NotesImage = { label: string; mime: string; data: Uint8Array };

export interface NotesModel {
  readonly id: string;
  generate(input: { system: string; prompt: string; images?: NotesImage[]; thermometer?: boolean }): Promise<unknown>;
}

export type SummaryFailure = "no-key" | "empty" | "audio-pending" | "no-speech" | "model-error" | "parse-error";

export class SummaryError extends Error {
  failure: SummaryFailure;

  constructor(failure: SummaryFailure, message: string) {
    super(message);
    this.name = "SummaryError";
    this.failure = failure;
  }
}

export function gatewayNotesModel(credential: AiCredential | null = null): NotesModel | null {
  if (!hasGatewayKey()) return null;
  const id = notesModelId();
  const byok = byokProviderOptions(credential);
  return {
    id,
    async generate({ system, prompt, images = [], thermometer = false }) {
      const { generateText, Output } = await import("ai");
      const output = thermometer ? Output.object({ schema: modelOutputWithThermometerSchema }) : Output.object({ schema: modelOutputSchema });
      const result =
        images.length === 0
          ? await generateText({ model: id, system, prompt, output, maxRetries: 2, ...byok })
          : await generateText({
              model: id,
              system,
              messages: [
                {
                  role: "user",
                  content: [
                    { type: "text", text: prompt },
                    ...images.flatMap((image) => [
                      { type: "text" as const, text: `Print ${image.label}:` },
                      { type: "file" as const, data: image.data, mediaType: image.mime },
                    ]),
                  ],
                },
              ],
              output,
              maxRetries: 2,
              ...byok,
            });
      await recordByokOutcome(getPool(), credential, result.providerMetadata, { countsAsNote: true });
      return result.output;
    },
  };
}

export type DraftTemplate = { name: string; context: string; sections: TemplateSection[]; thermometer?: boolean };

export type ComposedNotes = GeneratedNotes & { suggestedTitle?: string };

export async function composeNotes(
  pool: Pool,
  meetingId: string,
  template: DraftTemplate,
  model: NotesModel | null,
): Promise<ComposedNotes> {
  const meeting = await loadMeetingWithoutAccessCheck(pool, meetingId);
  if (!meeting) throw new SummaryError("empty", "Reunião não encontrada.");
  const [note, transcript, glossary, screenshots] = await Promise.all([
    loadNote(pool, meetingId),
    listTranscriptLines(pool, meetingId),
    glossaryForUser(pool, meeting.ownerId),
    screenshotsForModel(pool, meetingId, LIMITS.screenshotsForNotes),
  ]);
  const prints = screenshots.map((screenshot, index) => ({ ...screenshot, label: `P${index + 1}` }));
  if (transcript.length === 0 && !note.myNotes.trim()) {
    if (meeting.source === "audio" || meeting.source === "app") {
      const pending = await countPendingChunks(pool, meetingId);
      if (pending > 0) throw new SummaryError("audio-pending", "O áudio desta gravação ainda não virou texto.");
      throw new SummaryError("no-speech", "A gravação não tem nenhuma fala transcrita.");
    }
    throw new SummaryError("empty", "Não há transcrição nem anotações para resumir.");
  }
  if (!model) {
    throw new SummaryError("no-key", "A chave do AI Gateway não está configurada.");
  }
  const prompt = buildNotesPrompt({
    title: meeting.title,
    template,
    myNotes: note.myNotes,
    transcript,
    startedAt: meeting.startedAt,
    ownerName: meeting.ownerName,
    glossary,
    prints: prints.map((print) => ({ label: print.label, at: print.at, app: print.app, window: print.window })),
  });
  let raw: unknown;
  try {
    raw = await model.generate({
      system: NOTES_SYSTEM_PROMPT,
      prompt,
      ...(template.thermometer ? { thermometer: true } : {}),
      ...(prints.length > 0 ? { images: prints.map((print) => ({ label: print.label, mime: print.mime, data: print.image })) } : {}),
    });
  } catch (error) {
    throw new SummaryError("model-error", error instanceof Error ? error.message : "Falha ao chamar o modelo.");
  }
  try {
    const generated = parseGeneratedNotes(raw, template, model.id);
    const withPrints = prints.length > 0 ? { ...generated, prints: Object.fromEntries(prints.map((print) => [print.label, print.id])) } : generated;
    const suggestedTitle = suggestedTitleOf(raw);
    return suggestedTitle ? { ...withPrints, suggestedTitle } : withPrints;
  } catch (error) {
    throw new SummaryError("parse-error", error instanceof Error ? error.message : "Resposta inválida do modelo.");
  }
}

export async function nameUntitledMeeting(pool: Pool, meetingId: string, suggestedTitle: string): Promise<boolean> {
  const current = await pool.query<{ title: string; content_key: string | null }>("SELECT title, content_key FROM meetings WHERE id = $1 AND deleted_at IS NULL", [meetingId]);
  const row = current.rows[0];
  if (!row || (await isSealedMeeting(pool, meetingId))) return false;
  const cipher = await cipherOfMeeting(meetingId, row.content_key);
  if (!isGenericMeetingTitle(cipher.open(row.title))) return false;
  const renamed = await pool.query("UPDATE meetings SET title = $2, updated_at = now() WHERE id = $1 AND title = $3", [
    meetingId,
    cipher.seal(suggestedTitle.slice(0, LIMITS.titleChars)),
    row.title,
  ]);
  return (renamed.rowCount ?? 0) > 0;
}

export type GenerateOutcome = { ok: true; template: Template } | { ok: false; failure: SummaryFailure };

export function generateNotesForMeeting(
  pool: Pool,
  meetingId: string,
  options: { model?: NotesModel | null; templateId?: string | null; onRequest?: boolean } = {},
): Promise<GenerateOutcome> {
  return trackSummaryRun(meetingId, () => generateNotes(pool, meetingId, options), { beat: () => renewSummarizing(pool, meetingId) });
}

async function generateNotes(
  pool: Pool,
  meetingId: string,
  options: { model?: NotesModel | null; templateId?: string | null; onRequest?: boolean },
): Promise<GenerateOutcome> {
  const meeting = await loadMeetingWithoutAccessCheck(pool, meetingId);
  if (!meeting || meeting.state === "recording") return { ok: false, failure: "empty" };
  if (await isSealedMeeting(pool, meetingId)) {
    await setMeetingState(pool, meetingId, "ready", null);
    return { ok: false, failure: "empty" };
  }
  await markSummarizing(pool, meetingId);
  forwardMeetingTranscriptSoon(pool, meetingId);
  const model = options.model === undefined ? gatewayNotesModel(await loadAiCredential(pool, meeting.ownerId)) : options.model;
  try {
    const templates = await listTemplatesForUser(pool, meeting.ownerId);
    const template = pickTemplate(
      templates,
      options.templateId ?? meeting.templateId,
      meeting.title,
      meeting.ownerId,
    );
    if (!template) throw new SummaryError("empty", "Nenhum modelo de nota disponível.");
    const { suggestedTitle, ...generated } = await composeNotes(pool, meetingId, template, model);
    const firstSummary = !options.onRequest && (await awaitsFirstSummary(pool, meetingId));
    await saveGeneratedNotes(pool, meetingId, generated, template.id);
    await pool.query("UPDATE meetings SET template_id = $2 WHERE id = $1", [meetingId, template.id]);
    if (suggestedTitle) await nameUntitledMeeting(pool, meetingId, suggestedTitle);
    await setMeetingState(pool, meetingId, "ready", null);
    if (firstSummary) void announceSummaryReady(pool, meetingId);
    return { ok: true, template };
  } catch (error) {
    const failure: SummaryFailure = error instanceof SummaryError ? error.failure : "model-error";
    if (!(error instanceof SummaryError) || failure === "model-error") {
      console.error(`[aveia] resumo falhou para ${meetingId}`, error);
    }
    await setMeetingState(pool, meetingId, "summary-failed", failure);
    return { ok: false, failure };
  }
}
