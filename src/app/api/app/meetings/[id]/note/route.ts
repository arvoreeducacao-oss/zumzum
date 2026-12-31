import { buildAppNoteView } from "@/lib/app-views";
import { primaryPublicUrl } from "@/lib/config";
import { appTokenRoute, json } from "@/lib/http";
import { requireReadableMeeting } from "@/lib/route-helpers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute<{ id: string }>(async ({ request, user, params, pool }) => {
  const found = await requireReadableMeeting(pool, params.id, user);
  return json(await buildAppNoteView(pool, user, found, primaryPublicUrl(request)));
});
