import { appRoute, json } from "@/lib/http";
import { phoneRowsOf } from "@/lib/phone-rows";
import { sealedTitle } from "@/lib/sealed-view";
import { searchMeetingsForViewer } from "@/lib/meeting-search";

export const dynamic = "force-dynamic";

const QUICK_RESULTS_PER_GROUP = 3;

export const GET = appRoute(async ({ request, user, pool }) => {
  const params = new URL(request.url).searchParams;
  const everything = params.get("all") === "1";
  const viewer = { id: user.id, email: user.email, name: user.name };
  const search = await searchMeetingsForViewer(pool, viewer, params.get("q") ?? "", everything ? undefined : QUICK_RESULTS_PER_GROUP);
  const items = everything ? search.groups.flatMap((group) => group.results.map((result) => result.item)) : [];
  const rows = new Map((await phoneRowsOf(pool, { items, tasks: new Map() }, viewer, new Date())).map((row) => [row.id, row]));
  return json({
    query: search.query,
    total: search.total,
    limited: search.limited,
    groups: search.groups.map((group) => ({
      match: group.match,
      label: group.label,
      results: group.results.map((result) => ({
        id: result.item.id,
        title: result.item.sealed ? sealedTitle(result.item.startedAt) : result.item.title || "Sem título",
        sealed: result.item.sealed,
        startedAt: result.item.startedAt,
        source: result.item.source,
        snippet: result.snippet,
        speaker: result.speaker,
        row: rows.get(result.item.id),
      })),
    })),
  });
});
