import { appRoute, json, readJsonBody } from "@/lib/http";
import { endMeeting } from "@/lib/meetings";
import { requireOwnedMeeting, summarizeInBackground } from "@/lib/route-helpers";

export const dynamic = "force-dynamic";

export const POST = appRoute<{ id: string }>(async ({ request, user, params, pool }) => {
  const { meeting } = await requireOwnedMeeting(pool, params.id, user);
  const body = await readJsonBody(request);
  const ended = await endMeeting(pool, meeting.id, body.reason === "inactivity" ? "inactivity" : "stopped");
  if (ended) summarizeInBackground(pool, meeting.id, meeting.ownerName);
  return json({ ok: true, ended });
});
