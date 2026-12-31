import { appTokenRoute } from "@/lib/http";
import { shareMeeting } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const PUT = appTokenRoute(shareMeeting);
