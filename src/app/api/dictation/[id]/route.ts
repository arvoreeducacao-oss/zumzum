import { forgetDictationHandler } from "@/lib/dictation/handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const DELETE = appRoute(forgetDictationHandler);
