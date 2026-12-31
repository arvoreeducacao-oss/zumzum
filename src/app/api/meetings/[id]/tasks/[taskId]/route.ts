import { appRoute } from "@/lib/http";
import { markMeetingTask } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const PUT = appRoute(markMeetingTask);
