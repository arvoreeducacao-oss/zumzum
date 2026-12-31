import { dictationPreferencesHandler } from "@/lib/dictation/handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute(dictationPreferencesHandler);
export const PUT = appRoute(dictationPreferencesHandler);
