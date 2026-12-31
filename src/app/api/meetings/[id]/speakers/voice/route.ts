import { appRoute } from "@/lib/http";
import { dropMeetingVoiceRepeats, readMeetingVoice } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const GET = appRoute(readMeetingVoice);
export const DELETE = appRoute(dropMeetingVoiceRepeats);
