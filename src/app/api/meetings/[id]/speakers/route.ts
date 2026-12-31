import { appRoute } from "@/lib/http";
import { assignMeetingSpeaker, listMeetingSpeakersForViewer } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const GET = appRoute(listMeetingSpeakersForViewer);
export const PUT = appRoute(assignMeetingSpeaker);
