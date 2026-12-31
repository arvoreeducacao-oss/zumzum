import { audioChunkHandler } from "@/lib/audio-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appRoute(audioChunkHandler("audio"));
