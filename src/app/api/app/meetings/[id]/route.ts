import { primaryPublicUrl } from "@/lib/config";
import { notFound } from "@/lib/errors";
import { appTokenRoute, extRoute, json } from "@/lib/http";
import { isMeetingId } from "@/lib/ids";
import { trashMeeting, updateMeeting } from "@/lib/meeting-handlers";
import { loadNote, readMeetingAs } from "@/lib/meetings";
import { buildNoteMarkdown } from "@/lib/note-markdown";

export const dynamic = "force-dynamic";

const MEETING_NOT_FOUND = "Não encontrei essa reunião entre as que você pode ler.";

export async function GET(request: Request, context: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await context.params;
  return extRoute(async ({ user, pool }) => {
    if (!isMeetingId(id)) throw notFound(MEETING_NOT_FOUND);
    const found = await readMeetingAs(pool, id, { id: user.id, email: user.email });
    if (!found || found.access.inTrash) throw notFound(MEETING_NOT_FOUND);
    const { meeting, access } = found;
    const note = await loadNote(pool, meeting.id);
    const title = meeting.title || "Sem título";
    return json({
      id: meeting.id,
      title,
      url: `${primaryPublicUrl(request)}/n/${meeting.id}`,
      startedAt: meeting.startedAt.toISOString(),
      endedAt: meeting.endedAt ? meeting.endedAt.toISOString() : null,
      durationSeconds: meeting.seconds,
      state: meeting.state,
      owner: meeting.ownerName,
      mine: meeting.ownerId === user.id,
      summary: note.generated?.summary || null,
      markdown: buildNoteMarkdown(title, note, access.canReadOwnerNotes),
      transcriptAvailable: access.canReadTranscript,
    });
  }, "app")(request);
}

export const PATCH = appTokenRoute(updateMeeting);

export const DELETE = appTokenRoute(trashMeeting);
