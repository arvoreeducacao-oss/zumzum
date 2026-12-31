import { dictationPreferencesHandler } from "@/lib/dictation/handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(dictationPreferencesHandler);
export const PUT = appTokenRoute(dictationPreferencesHandler);
