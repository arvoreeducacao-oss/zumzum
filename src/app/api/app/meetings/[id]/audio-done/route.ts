import { appTokenRoute, json, readJsonBody } from "@/lib/http";
import { claimAppAudioDone } from "@/lib/meetings";
import { finishAppRecordingInBackground, requireOwnedMeeting } from "@/lib/route-helpers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute<{ id: string }>(async ({ request, user, params, pool }) => {
  const { meeting } = await requireOwnedMeeting(pool, params.id, user);
  const body = await readJsonBody(request);
  const summarizing = await claimAppAudioDone(pool, meeting.id, body.reason === "inactivity" ? "inactivity" : "stopped");
  if (summarizing) void finishAppRecordingInBackground(pool, meeting.id, user.name);
  return json({ summarizing });
});
