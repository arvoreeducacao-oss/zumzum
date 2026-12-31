import { audioChunkHandler } from "@/lib/audio-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(audioChunkHandler("app", { returnText: true }));
