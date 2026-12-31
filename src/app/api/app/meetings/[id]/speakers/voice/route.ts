import { appTokenRoute } from "@/lib/http";
import { dropMeetingVoiceRepeats, readMeetingVoice } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(readMeetingVoice);
export const DELETE = appTokenRoute(dropMeetingVoiceRepeats);
