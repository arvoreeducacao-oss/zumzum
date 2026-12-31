import { appTokenRoute } from "@/lib/http";
import { askAcrossMeetings } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(askAcrossMeetings);
