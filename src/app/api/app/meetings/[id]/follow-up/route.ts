import { appTokenRoute } from "@/lib/http";
import { draftMeetingFollowUp } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(draftMeetingFollowUp);
