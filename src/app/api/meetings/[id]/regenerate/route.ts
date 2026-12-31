import { appRoute } from "@/lib/http";
import { regenerateMeetingNotes } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const POST = appRoute(regenerateMeetingNotes);
