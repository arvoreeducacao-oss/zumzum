import { micAudioHandler } from "@/lib/audio-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(micAudioHandler());
