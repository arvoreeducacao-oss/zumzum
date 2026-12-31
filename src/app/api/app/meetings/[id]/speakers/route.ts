import { appTokenRoute } from "@/lib/http";
import { assignMeetingSpeaker, listMeetingSpeakersForViewer } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(listMeetingSpeakersForViewer);
export const PUT = appTokenRoute(assignMeetingSpeaker);
