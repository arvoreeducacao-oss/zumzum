import { appRoute, json, readJsonBody } from "@/lib/http";
import { endMeeting } from "@/lib/meetings";
import { momentWithin } from "@/lib/recording-times";
import { requireOwnedMeeting, summarizeInBackground } from "@/lib/route-helpers";

export const dynamic = "force-dynamic";

export const POST = appRoute<{ id: string }>(async ({ request, user, params, pool }) => {
  const { meeting } = await requireOwnedMeeting(pool, params.id, user);
  const body = await readJsonBody(request);
  const receivedAt = Date.now();
  const endedAt = momentWithin(body.endedAt, meeting.startedAt.getTime(), receivedAt) ?? receivedAt;
  const ended = await endMeeting(pool, meeting.id, body.reason === "inactivity" ? "inactivity" : "stopped", new Date(endedAt));
  if (ended) summarizeInBackground(pool, meeting.id, meeting.ownerName);
  return json({ ok: true, ended });
});
