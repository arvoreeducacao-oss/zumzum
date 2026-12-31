import { appTokenRoute } from "@/lib/http";
import { saveMeetingMyNotes } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const PUT = appTokenRoute(saveMeetingMyNotes);
