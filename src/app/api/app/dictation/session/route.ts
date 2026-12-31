import { dictationSessionHandler } from "@/lib/dictation/handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(dictationSessionHandler);
