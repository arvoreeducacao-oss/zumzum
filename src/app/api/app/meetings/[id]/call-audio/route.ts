import { callAudioHandler } from "@/lib/audio-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(callAudioHandler("app"));
