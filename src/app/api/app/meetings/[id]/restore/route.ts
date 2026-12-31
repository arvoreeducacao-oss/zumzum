import { appTokenRoute } from "@/lib/http";
import { restoreMeeting } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(restoreMeeting);
