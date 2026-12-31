import { receiveAppSealedAudio } from "@/lib/colmeia-audio-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(receiveAppSealedAudio);
