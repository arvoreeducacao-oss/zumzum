import { readColmeiaAudioKey } from "@/lib/colmeia-audio-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(readColmeiaAudioKey);
