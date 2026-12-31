import { buildAppLiveView } from "@/lib/app-views";
import { appTokenRoute, json } from "@/lib/http";
import { requireReadableMeeting } from "@/lib/route-helpers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute<{ id: string }>(async ({ request, user, params, pool }) => {
  const found = await requireReadableMeeting(pool, params.id, user);
  const sinceMillis = Date.parse(new URL(request.url).searchParams.get("since") ?? "");
  return json(await buildAppLiveView(pool, found, Number.isFinite(sinceMillis) ? new Date(sinceMillis) : null));
});
