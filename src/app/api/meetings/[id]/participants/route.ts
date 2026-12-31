import { appRoute } from "@/lib/http";
import { addParticipant, removeParticipant } from "@/lib/participant-handlers";

export const dynamic = "force-dynamic";

export const POST = appRoute(addParticipant);
export const DELETE = appRoute(removeParticipant);
