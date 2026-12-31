import { z } from "zod";
import { cleanSuggestedTitle } from "../meeting-title";
import { parseThermometer, thermometerMarkdownLines, thermometerOutputSchema, type Thermometer } from "./thermometer";

export type TemplateSection = { title: string; instruction: string };

export type GeneratedItem = { text: string; mine: boolean };
export type GeneratedSection = { title: string; items: GeneratedItem[] };
export type TaskKind = "explicit" | "inferred";
export type GeneratedTask = { id: string; text: string; owner: string; kind: TaskKind; mine: boolean };
export type GeneratedNotes = {
  summary: string;
  sections: GeneratedSection[];
  templateName: string;
  model: string;
  tasks?: GeneratedTask[];
  prints?: Record<string, string>;
  thermometer?: Thermometer;
};

const PRINT_REF_PATTERN = /\s*\[(P[1-9][0-9]{0,2})\]/g;

export function splitPrintRefs(text: string): { text: string; print: string | null }[] {
  const pieces: { text: string; print: string | null }[] = [];
  let last = 0;
  for (const match of text.matchAll(PRINT_REF_PATTERN)) {
    const start = match.index ?? 0;
    if (start > last) pieces.push({ text: text.slice(last, start), print: null });
    pieces.push({ text: "", print: match[1] ?? null });
    last = start + match[0].length;
  }
  if (last < text.length) pieces.push({ text: text.slice(last), print: null });
  return pieces;
}

export function stripPrintRefs(text: string): string {
  return text.replace(PRINT_REF_PATTERN, "");
}

export const modelOutputSchema = z.object({
  title: z.string().describe("Um título curto para a reunião, de 2 a 6 palavras, com o assunto principal."),
  summary: z.string().describe("Uma frase que resume a reunião inteira."),
  sections: z.array(
    z.object({
      title: z.string().describe("Título da seção, exatamente como foi pedido."),
      items: z.array(
        z.object({
          text: z.string().describe("Um item da seção, em uma frase. Use **negrito** só para nomes ou para o ponto central."),
          fromMyNotes: z
            .boolean()
            .describe("true quando o item veio das anotações que a pessoa digitou durante a reunião."),
        }),
      ),
    }),
  ),
  tasks: z
    .array(
      z.object({
        text: z.string().describe("A tarefa, começando por um verbo, em uma frase."),
        owner: z.string().describe("Nome de quem ficou com a tarefa, como aparece na transcrição. Vazio quando ninguém ficou."),
        explicit: z.boolean().describe("true quando alguém pediu a tarefa ou assumiu em voz alta; false quando ela foi deduzida da conversa."),
        mine: z.boolean().describe("true quando quem ficou com a tarefa é a pessoa que gravou a reunião."),
      }),
    )
    .describe("As tarefas que saíram da reunião. Lista vazia quando não houve nenhuma."),
});

export const modelOutputWithThermometerSchema = modelOutputSchema.extend({
  thermometer: thermometerOutputSchema.describe("O termômetro da conversa com a outra parte."),
});

export class NotesParseError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "NotesParseError";
  }
}

const MAX_ITEMS_PER_SECTION = 40;
const MAX_ITEM_CHARS = 700;
const MAX_SUMMARY_CHARS = 500;
const MAX_TASKS = 30;
const MAX_TASK_OWNER_CHARS = 120;

function fnv1a(input: string, seed: number): string {
  let hash = seed >>> 0;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

export function taskIdOf(text: string): string {
  const key = text.toLowerCase().replace(/\s+/g, " ").trim();
  return `${fnv1a(key, 0x811c9dc5)}${fnv1a(key, 0x9747b28c)}`;
}

export function parseTasks(raw: unknown): GeneratedTask[] {
  if (!Array.isArray(raw)) return [];
  const tasks: GeneratedTask[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    if (typeof entry !== "object" || entry === null) continue;
    const record = entry as Record<string, unknown>;
    const text = cleanItemText(record.text);
    if (!text || seen.has(text.toLowerCase())) continue;
    seen.add(text.toLowerCase());
    const owner = typeof record.owner === "string" ? record.owner.replace(/\s+/g, " ").trim().slice(0, MAX_TASK_OWNER_CHARS) : "";
    tasks.push({ id: taskIdOf(text), text, owner, kind: toBoolean(record.explicit) ? "explicit" : "inferred", mine: toBoolean(record.mine) });
    if (tasks.length >= MAX_TASKS) break;
  }
  return tasks;
}

function normalizeTitle(title: string): string {
  return title
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function unwrapJsonText(raw: string): unknown {
  const trimmed = raw.trim();
  const fenced = /^```(?:json)?\s*([\s\S]*?)\s*```$/i.exec(trimmed);
  const candidate = fenced?.[1] ?? trimmed;
  const start = candidate.indexOf("{");
  const end = candidate.lastIndexOf("}");
  if (start === -1 || end <= start) {
    throw new NotesParseError("A resposta do modelo não trouxe um objeto JSON.");
  }
  try {
    return JSON.parse(candidate.slice(start, end + 1));
  } catch {
    throw new NotesParseError("A resposta do modelo não é um JSON válido.");
  }
}

function cleanItemText(value: unknown): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().replace(/^[-*•]\s+/, "").slice(0, MAX_ITEM_CHARS);
}

function toBoolean(value: unknown): boolean {
  return value === true || value === "true";
}

export function parseGeneratedNotes(
  raw: unknown,
  template: { name: string; sections: TemplateSection[]; thermometer?: boolean },
  model: string,
): GeneratedNotes {
  const value = typeof raw === "string" ? unwrapJsonText(raw) : raw;
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new NotesParseError("A resposta do modelo não é um objeto.");
  }
  const record = value as Record<string, unknown>;
  const rawSections = Array.isArray(record.sections) ? record.sections : [];
  const itemsByTitle = new Map<string, GeneratedItem[]>();
  for (const rawSection of rawSections) {
    if (typeof rawSection !== "object" || rawSection === null) continue;
    const section = rawSection as Record<string, unknown>;
    if (typeof section.title !== "string") continue;
    const rawItems = Array.isArray(section.items) ? section.items : [];
    const items: GeneratedItem[] = [];
    for (const rawItem of rawItems) {
      if (typeof rawItem === "string") {
        const text = cleanItemText(rawItem);
        if (text) items.push({ text, mine: false });
        continue;
      }
      if (typeof rawItem !== "object" || rawItem === null) continue;
      const item = rawItem as Record<string, unknown>;
      const text = cleanItemText(item.text);
      if (!text) continue;
      items.push({ text, mine: toBoolean(item.fromMyNotes ?? item.mine) });
      if (items.length >= MAX_ITEMS_PER_SECTION) break;
    }
    const key = normalizeTitle(section.title);
    itemsByTitle.set(key, [...(itemsByTitle.get(key) ?? []), ...items].slice(0, MAX_ITEMS_PER_SECTION));
  }
  const sections: GeneratedSection[] = template.sections.map((section) => ({
    title: section.title,
    items: itemsByTitle.get(normalizeTitle(section.title)) ?? [],
  }));
  const summary =
    typeof record.summary === "string" ? record.summary.replace(/\s+/g, " ").trim().slice(0, MAX_SUMMARY_CHARS) : "";
  const hasAnyItem = sections.some((section) => section.items.length > 0);
  const tasks = parseTasks(record.tasks);
  if (!summary && !hasAnyItem && tasks.length === 0) {
    throw new NotesParseError("A resposta do modelo veio vazia.");
  }
  const thermometer = template.thermometer ? parseThermometer(record.thermometer) : null;
  return { summary, sections, templateName: template.name, model, tasks, ...(thermometer ? { thermometer } : {}) };
}

export function suggestedTitleOf(raw: unknown): string | null {
  let value: unknown = raw;
  if (typeof raw === "string") {
    try {
      value = unwrapJsonText(raw);
    } catch {
      return null;
    }
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) return null;
  return cleanSuggestedTitle((value as Record<string, unknown>).title);
}

export function notesToPlainText(title: string, notes: GeneratedNotes): string {
  const lines: string[] = [`# ${title}`, ""];
  if (notes.summary) lines.push(notes.summary, "");
  if (notes.thermometer) lines.push(...thermometerMarkdownLines(notes.thermometer), "");
  for (const section of notes.sections) {
    if (section.items.length === 0) continue;
    lines.push(`## ${section.title}`);
    for (const item of section.items) lines.push(`- ${stripPrintRefs(item.text)}`);
    lines.push("");
  }
  const tasks = notes.tasks ?? [];
  if (tasks.length > 0) {
    lines.push("## Tarefas");
    for (const task of tasks) lines.push(`- [ ] ${task.text}${task.owner ? ` (${task.owner})` : ""}${task.kind === "inferred" ? " · inferida" : ""}`);
    lines.push("");
  }
  return lines.join("\n").trim();
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

export function renameInNotes(notes: GeneratedNotes, from: string, to: string): GeneratedNotes {
  const pattern = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRegExp(from)}(?![\\p{L}\\p{N}])`, "gu");
  const swap = (text: string) => text.replace(pattern, () => to);
  return {
    ...notes,
    summary: swap(notes.summary),
    sections: notes.sections.map((section) => ({ ...section, items: section.items.map((item) => ({ ...item, text: swap(item.text) })) })),
    ...(notes.tasks ? { tasks: notes.tasks.map((task) => ({ ...task, text: swap(task.text), owner: task.owner === from ? to : swap(task.owner) })) } : {}),
    ...(notes.thermometer
      ? {
          thermometer: {
            ...notes.thermometer,
            reason: swap(notes.thermometer.reason),
            signals: notes.thermometer.signals.map((signal) => ({ ...signal, text: swap(signal.text) })),
          },
        }
      : {}),
  };
}
