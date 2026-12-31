import { CALL_NAMES, callAddress } from "@/lib/calendar/call-place";
import { notFound } from "@/lib/errors";
import { toneOf } from "@/lib/faces";
import { appTokenRoute, json } from "@/lib/http";
import { loadMeetingPrep } from "@/lib/meeting-prep";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute<{ event: string }>(async ({ user, params, pool }) => {
  const prep = await loadMeetingPrep(pool, user, params.event, new Date());
  if (prep.state === "missing") throw notFound("Não encontrei essa reunião na sua agenda.");
  if (prep.state !== "ready") return json(prep);
  return json({
    state: prep.state,
    event: {
      ...prep.event,
      callName: CALL_NAMES[prep.event.joinKind],
      callAddress: callAddress(prep.event.joinUrl),
    },
    whenLabel: prep.whenLabel,
    participants: prep.participants.map((person) => ({
      name: person.name,
      initials: person.initials,
      photoUrl: person.photoUrl,
      tone: person.isViewer ? "me" : toneOf(person.name),
      email: person.email,
      recorded: person.recorded,
      spoke: person.spoke,
      added: person.added,
      invited: person.invited,
    })),
    teams: prep.teams,
    onEnd: prep.onEnd,
    folders: prep.folders,
    notes: prep.notes,
    autoStart: prep.autoStart,
  });
});
