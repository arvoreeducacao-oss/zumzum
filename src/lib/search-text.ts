export type SearchMatch = "title" | "notes" | "transcript";

export const SEARCH_MATCH_ORDER: SearchMatch[] = ["title", "notes", "transcript"];

export const SEARCH_MATCH_LABELS: Record<SearchMatch, string> = {
  title: "No título",
  notes: "Nas notas",
  transcript: "Nas transcrições",
};

const SNIPPET_TRIM_AFTER = 50;
const SNIPPET_LEAD = 30;
const SNIPPET_LENGTH = 180;

export function normalizeSearchQuery(raw: string): string {
  return raw.trim().slice(0, 200);
}

export function searchNeedle(term: string): string {
  return term.toLocaleLowerCase("pt-BR");
}

export function textMatches(text: string | null | undefined, needle: string): boolean {
  return typeof text === "string" && text !== "" && text.toLocaleLowerCase("pt-BR").includes(needle);
}

function plainText(text: string): string {
  return text
    .replace(/^\s*(?:[-*+>]|#{1,6}|\d+[.)])\s+/gm, "")
    .replace(/[*_`]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

export function excerptAround(text: string, query: string): string {
  const plain = plainText(text);
  const index = plain.toLocaleLowerCase("pt-BR").indexOf(query.toLocaleLowerCase("pt-BR"));
  if (index <= SNIPPET_TRIM_AFTER) return plain.length > SNIPPET_LENGTH ? `${plain.slice(0, SNIPPET_LENGTH).trimEnd()}…` : plain;
  const roughStart = index - SNIPPET_LEAD;
  const wordStart = plain.indexOf(" ", roughStart);
  const start = wordStart === -1 || wordStart >= index ? roughStart : wordStart + 1;
  const body = plain.slice(start, start + SNIPPET_LENGTH).trimEnd();
  return `…${body}${start + SNIPPET_LENGTH < plain.length ? "…" : ""}`;
}
