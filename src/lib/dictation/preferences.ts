import type { Pool } from "pg";
import { badRequest } from "../errors";

export type CleanupLevel = "none" | "light" | "medium";
export type DictationStyle = "formal" | "casual" | "very-casual";
export type AppCategory = "messages" | "email" | "documents" | "code" | "other";
export type Snippet = { trigger: string; text: string };

export type DictationPreferences = {
  cleanup: CleanupLevel;
  dictionary: string[];
  snippets: Snippet[];
  styles: Record<AppCategory, DictationStyle>;
};

export const DICTATION_LIMITS = { dictionaryWords: 300, wordChars: 60, snippets: 50, triggerChars: 40, snippetChars: 4000 } as const;

export const APP_CATEGORIES: AppCategory[] = ["messages", "email", "documents", "code", "other"];
const CLEANUP_LEVELS: CleanupLevel[] = ["none", "light", "medium"];
const STYLES: DictationStyle[] = ["formal", "casual", "very-casual"];

export const DEFAULT_DICTATION_PREFERENCES: DictationPreferences = {
  cleanup: "light",
  dictionary: [],
  snippets: [],
  styles: { messages: "casual", email: "formal", documents: "formal", code: "casual", other: "casual" },
};

const CATEGORY_APPS: [AppCategory, string[]][] = [
  ["messages", ["slack", "whatsapp", "telegram", "discord", "teams", "messages", "mensagens", "signal", "messenger", "google chat"]],
  ["email", ["mail", "outlook", "gmail", "spark", "superhuman", "thunderbird", "hey"]],
  ["documents", ["notion", "docs", "word", "pages", "obsidian", "bear", "notes", "notas", "craft", "linear", "jira", "confluence", "leaf"]],
  ["code", ["code", "cursor", "terminal", "iterm", "warp", "ghostty", "xcode", "zed", "intellij", "webstorm", "pycharm", "windsurf", "claude", "t3", "codex", "kitty", "alacritty"]],
];

export function categoryOfApp(app: string): AppCategory {
  const name = app.trim().toLowerCase();
  if (!name) return "other";
  for (const [category, needles] of CATEGORY_APPS) {
    if (needles.some((needle) => name === needle || name.includes(needle))) return category;
  }
  return "other";
}

function asRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

function cleanWord(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim().slice(0, DICTATION_LIMITS.wordChars) : "";
}

function cleanDictionary(value: unknown[]): string[] {
  const seen = new Set<string>();
  const words: string[] = [];
  for (const entry of value) {
    const word = cleanWord(entry);
    if (!word || seen.has(word.toLowerCase())) continue;
    seen.add(word.toLowerCase());
    words.push(word);
    if (words.length >= DICTATION_LIMITS.dictionaryWords) break;
  }
  return words;
}

function cleanSnippets(value: unknown[]): Snippet[] {
  const seen = new Set<string>();
  const snippets: Snippet[] = [];
  for (const entry of value) {
    const record = asRecord(entry);
    const trigger = typeof record.trigger === "string" ? record.trigger.replace(/\s+/g, " ").trim().slice(0, DICTATION_LIMITS.triggerChars) : "";
    const text = typeof record.text === "string" ? record.text.trim().slice(0, DICTATION_LIMITS.snippetChars) : "";
    if (!trigger || !text || seen.has(trigger.toLowerCase())) continue;
    seen.add(trigger.toLowerCase());
    snippets.push({ trigger, text });
    if (snippets.length >= DICTATION_LIMITS.snippets) break;
  }
  return snippets;
}

function cleanStyles(value: unknown): Record<AppCategory, DictationStyle> {
  const record = asRecord(value);
  const styles = { ...DEFAULT_DICTATION_PREFERENCES.styles };
  for (const category of APP_CATEGORIES) {
    const style = record[category];
    if (STYLES.includes(style as DictationStyle)) styles[category] = style as DictationStyle;
  }
  return styles;
}

export function parseDictationPreferences(raw: unknown): DictationPreferences {
  const stored = asRecord(asRecord(raw).dictation);
  return {
    cleanup: CLEANUP_LEVELS.includes(stored.cleanup as CleanupLevel) ? (stored.cleanup as CleanupLevel) : DEFAULT_DICTATION_PREFERENCES.cleanup,
    dictionary: Array.isArray(stored.dictionary) ? cleanDictionary(stored.dictionary) : [],
    snippets: Array.isArray(stored.snippets) ? cleanSnippets(stored.snippets) : [],
    styles: cleanStyles(stored.styles),
  };
}

export function parseDictationPatch(body: Record<string, unknown>): Partial<DictationPreferences> {
  const patch: Partial<DictationPreferences> = {};
  if ("cleanup" in body) {
    if (!CLEANUP_LEVELS.includes(body.cleanup as CleanupLevel)) throw badRequest("Escolha quanto o ZumZum arruma o texto: nada, pouco ou mais.");
    patch.cleanup = body.cleanup as CleanupLevel;
  }
  if ("dictionary" in body) {
    if (!Array.isArray(body.dictionary) || body.dictionary.length > DICTATION_LIMITS.dictionaryWords) {
      throw badRequest(`O dicionário aceita até ${DICTATION_LIMITS.dictionaryWords} palavras.`);
    }
    patch.dictionary = cleanDictionary(body.dictionary);
  }
  if ("snippets" in body) {
    if (!Array.isArray(body.snippets) || body.snippets.length > DICTATION_LIMITS.snippets) {
      throw badRequest(`Cabem até ${DICTATION_LIMITS.snippets} atalhos de texto.`);
    }
    patch.snippets = cleanSnippets(body.snippets);
  }
  if ("styles" in body) {
    const record = asRecord(body.styles);
    if (Object.entries(record).some(([category, style]) => !APP_CATEGORIES.includes(category as AppCategory) || !STYLES.includes(style as DictationStyle))) {
      throw badRequest("Escolha um estilo válido para cada tipo de app.");
    }
    patch.styles = cleanStyles(record);
  }
  return patch;
}

export async function loadDictationPreferences(pool: Pool, userId: string): Promise<DictationPreferences> {
  const result = await pool.query<{ preferences: unknown }>("SELECT preferences FROM users WHERE id = $1", [userId]);
  return parseDictationPreferences(result.rows[0]?.preferences);
}

export async function saveDictationPreferences(pool: Pool, userId: string, patch: Partial<DictationPreferences>): Promise<DictationPreferences> {
  const result = await pool.query<{ preferences: unknown }>(
    `UPDATE users
        SET preferences = jsonb_set(preferences, '{dictation}', COALESCE(preferences->'dictation', '{}'::jsonb) || $2::jsonb)
      WHERE id = $1
      RETURNING preferences`,
    [userId, JSON.stringify(patch)],
  );
  return parseDictationPreferences(result.rows[0]?.preferences);
}
