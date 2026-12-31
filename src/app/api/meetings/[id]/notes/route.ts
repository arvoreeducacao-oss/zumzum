import { appRoute } from "@/lib/http";
import { saveMeetingMyNotes } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const PUT = appRoute(saveMeetingMyNotes);
