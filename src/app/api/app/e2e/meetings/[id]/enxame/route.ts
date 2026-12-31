import { sendSealedToColmeia } from "@/lib/colmeia-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(sendSealedToColmeia);
