import { callAudioHandler } from "@/lib/audio-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appRoute(callAudioHandler("audio"));
