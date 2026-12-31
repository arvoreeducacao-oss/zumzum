import { toAppMeetingItem } from "@/lib/app-views";
import { rowAccessesOf } from "@/lib/meeting-row-access";
import { primaryPublicUrl } from "@/lib/config";
import { appTokenRoute, json } from "@/lib/http";
import { searchMeetingsForViewer } from "@/lib/meeting-search";

export const dynamic = "force-dynamic";

const MAX_RESULTS_PER_GROUP = 200;

function perGroupFrom(raw: string | null): number {
  const parsed = Number.parseInt(raw ?? "", 10);
  return Number.isFinite(parsed) ? Math.min(Math.max(parsed, 1), MAX_RESULTS_PER_GROUP) : MAX_RESULTS_PER_GROUP;
}

export const GET = appTokenRoute(async ({ request, user, pool }) => {
  const params = new URL(request.url).searchParams;
  const search = await searchMeetingsForViewer(pool, { id: user.id, email: user.email }, params.get("q") ?? "", perGroupFrom(params.get("perGroup")));
  const baseUrl = primaryPublicUrl(request);
  const now = new Date();
  const accesses = await rowAccessesOf(pool, search.groups.flatMap((group) => group.results.map((result) => result.item)), { id: user.id, email: user.email });
  return json({
    query: search.query,
    total: search.total,
    limited: search.limited,
    groups: search.groups.map((group) => ({
      match: group.match,
      label: group.label,
      results: group.results.map((result) => ({
        meeting: toAppMeetingItem(result.item, user.id, baseUrl, now, accesses),
        snippet: result.snippet,
        speaker: result.speaker,
      })),
    })),
  });
});
