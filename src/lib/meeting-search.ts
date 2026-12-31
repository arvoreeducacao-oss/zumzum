import type { MeetingViewer } from "./authz";
import type { Db } from "./db";
import { listMeetingMatchesForViewer, type MeetingListItem, type MeetingTextMatch } from "./meetings";
import { excerptAround, normalizeSearchQuery, SEARCH_MATCH_LABELS, SEARCH_MATCH_ORDER, type SearchMatch } from "./search-text";

export { excerptAround, normalizeSearchQuery };

export type MeetingSearchResult = {
  item: MeetingListItem;
  match: SearchMatch;
  snippet: string;
  speaker: string;
};

export type MeetingSearchGroup = { match: SearchMatch; label: string; results: MeetingSearchResult[] };

export type MeetingSearch = { query: string; total: number; limited: boolean; groups: MeetingSearchGroup[] };

const SEARCH_LIMIT = 200;

function classify(match: MeetingTextMatch | undefined, query: string): Pick<MeetingSearchResult, "match" | "snippet" | "speaker"> {
  if (!match || match.inTitle) return { match: "title", snippet: "", speaker: "" };
  const notesText = match.sectionText ?? match.summaryText ?? match.myNotesText;
  if (notesText) return { match: "notes", snippet: excerptAround(notesText, query), speaker: "" };
  if (match.line) return { match: "transcript", snippet: excerptAround(match.line.text, query), speaker: match.line.speaker };
  return { match: "title", snippet: "", speaker: "" };
}

export async function searchMeetingsForViewer(db: Db, viewer: MeetingViewer, rawQuery: string, perGroup: number = SEARCH_LIMIT): Promise<MeetingSearch> {
  const query = normalizeSearchQuery(rawQuery);
  if (!query) return { query, total: 0, limited: false, groups: [] };
  const found = await listMeetingMatchesForViewer(db, viewer, { kind: "all" }, query, SEARCH_LIMIT + 1);
  const items = found.items.slice(0, SEARCH_LIMIT);
  const results = items.map((item) => ({ item, ...classify(found.matches.get(item.id), query) }));
  const groups = SEARCH_MATCH_ORDER.map((match) => ({
    match,
    label: SEARCH_MATCH_LABELS[match],
    results: results.filter((result) => result.match === match).slice(0, Math.max(perGroup, 1)),
  })).filter((group) => group.results.length > 0);
  return { query, total: items.length, limited: found.items.length > SEARCH_LIMIT, groups };
}
