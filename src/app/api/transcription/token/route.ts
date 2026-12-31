import { appRoute } from "@/lib/http";
import { transcriptionTokenHandler } from "@/lib/transcription-token";

export const dynamic = "force-dynamic";

export const POST = appRoute(transcriptionTokenHandler);
