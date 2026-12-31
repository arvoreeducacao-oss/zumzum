import { dictationHistoryHandler } from "@/lib/dictation/handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(dictationHistoryHandler);
