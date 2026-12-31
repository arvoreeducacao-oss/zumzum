import { appRoute } from "@/lib/http";
import { askAboutMeeting } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const POST = appRoute(askAboutMeeting);
