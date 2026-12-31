import { appTokenRoute } from "@/lib/http";
import { askAboutMeeting } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(askAboutMeeting);
