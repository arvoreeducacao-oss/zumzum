import { countPendingChunks } from "@/lib/chunks";
import { liveTranscriptionOn } from "@/lib/config";
import { appRoute, json } from "@/lib/http";
import { listTranscriptLines } from "@/lib/meetings";
import { requireReadableMeeting } from "@/lib/route-helpers";

export const dynamic = "force-dynamic";

export const GET = appRoute<{ id: string }>(async ({ request, user, params, pool }) => {
  const { meeting, access } = await requireReadableMeeting(pool, params.id, user);
  const sinceParam = new URL(request.url).searchParams.get("since");
  const sinceMillis = sinceParam ? Date.parse(sinceParam) : Number.NaN;
  const since = Number.isFinite(sinceMillis) ? new Date(sinceMillis) : null;
  const lines = access.canReadTranscript ? await listTranscriptLines(pool, meeting.id, since) : [];
  const pendingChunks = access.role === "owner" ? await countPendingChunks(pool, meeting.id) : 0;
  return json({
    state: meeting.state,
    startedAt: meeting.startedAt.toISOString(),
    now: new Date().toISOString(),
    captionsOffAt: meeting.captionsOffAt ? meeting.captionsOffAt.toISOString() : null,
    lastBeatAt: meeting.lastBeatAt ? meeting.lastBeatAt.toISOString() : null,
    endedReason: meeting.endedReason,
    liveTranscript: liveTranscriptionOn(),
    pendingChunks,
    lines,
  });
});
