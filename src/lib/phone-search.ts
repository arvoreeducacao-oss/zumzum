import type { PhoneRow, RowHit } from "./phone-row";
import type { SealedPreview } from "./sealed-open";
import { excerptAround, SEARCH_MATCH_LABELS, SEARCH_MATCH_ORDER, searchNeedle, type SearchMatch, textMatches } from "./search-text";

export type SearchScope = "all" | "mine" | "shared";
export type SearchAnswer = { groups: { match: SearchMatch; results: { id: string; snippet: string; speaker: string; row?: PhoneRow }[] }[] };
export type FoundHit = { match: SearchMatch; snippet: string; speaker: string };
export type FoundGroup = { key: SearchMatch; label: string; rows: PhoneRow[] };
export type Found = { groups: FoundGroup[]; hits: ReadonlyMap<string, RowHit>; total: number };

export const PHONE_SEARCH_PATH = "/search";
export const QUERY_PARAM = "q";
export const SCOPE_PARAM = "v";

const SCOPES: SearchScope[] = ["all", "mine", "shared"];
const COMPUTER_SCOPES: Record<SearchScope, string> = { all: "", mine: "minhas", shared: "compartilhadas" };

export function searchScopeFrom(value: string | null | undefined): SearchScope {
  return SCOPES.find((scope) => scope === value) ?? "all";
}

function pathWith(path: string, query: string, scope: string): string {
  const params = new URLSearchParams();
  if (query) params.set(QUERY_PARAM, query);
  if (scope) params.set(SCOPE_PARAM, scope);
  const text = params.toString();
  return text ? `${path}?${text}` : path;
}

export function phoneSearchHref(query: string, computerScope: string): string {
  const scope = SCOPES.find((candidate) => candidate !== "all" && COMPUTER_SCOPES[candidate] === computerScope) ?? "";
  return pathWith(PHONE_SEARCH_PATH, query, scope);
}

export function computerSearchHref(query: string, scope: SearchScope): string {
  return pathWith("/", query, COMPUTER_SCOPES[scope]);
}

export function inScope(row: Pick<PhoneRow, "isMine">, scope: SearchScope): boolean {
  return scope === "all" || (scope === "mine") === row.isMine;
}

export function findInSealed(shownTitle: string, preview: SealedPreview | null, query: string): FoundHit | null {
  const needle = searchNeedle(query);
  if (!needle) return null;
  if (textMatches(preview?.title ?? shownTitle, needle)) return { match: "title", snippet: "", speaker: "" };
  const sections = preview?.summary?.sections ?? [];
  const texts = [
    ...sections.flatMap((section) => section.items.map((item) => item.text)),
    preview?.summary?.summary,
    ...sections.map((section) => section.title),
    ...(preview?.tasks ?? []).map((task) => task.text),
  ];
  const found = texts.find((text) => textMatches(text, needle));
  return found ? { match: "notes", snippet: excerptAround(found, query), speaker: "" } : null;
}

export function gatherFound(rows: PhoneRow[], answer: SearchAnswer | null, sealed: ReadonlyMap<string, FoundHit>, query: string): Found {
  const listed = new Set(rows.map((row) => row.id));
  const hits = new Map<string, FoundHit>(sealed);
  const older: PhoneRow[] = [];
  for (const group of answer?.groups ?? []) {
    for (const { id, snippet, speaker, row } of group.results) {
      if (!row || row.sealed) continue;
      hits.set(id, { match: group.match, snippet, speaker });
      if (!listed.has(id)) older.push(row);
    }
  }
  const matched = [...rows, ...older].filter((row) => hits.has(row.id));
  return {
    groups: SEARCH_MATCH_ORDER.map((key): FoundGroup => ({ key, label: SEARCH_MATCH_LABELS[key], rows: matched.filter((row) => hits.get(row.id)?.match === key) })).filter((group) => group.rows.length > 0),
    hits: new Map([...hits].map(([id, { snippet, speaker }]) => [id, { query, snippet, speaker }])),
    total: matched.length,
  };
}
