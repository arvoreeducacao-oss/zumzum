import { appRoute } from "@/lib/http";
import { trashMeeting, updateMeeting } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const PATCH = appRoute(updateMeeting);

export const DELETE = appRoute(trashMeeting);
