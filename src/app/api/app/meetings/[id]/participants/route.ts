import { appTokenRoute } from "@/lib/http";
import { addParticipant, removeParticipant } from "@/lib/participant-handlers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(addParticipant);
export const DELETE = appTokenRoute(removeParticipant);
