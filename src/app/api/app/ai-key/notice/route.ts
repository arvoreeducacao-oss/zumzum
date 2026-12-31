import { dismissAiKeyFailureNotice } from "@/lib/ai-key-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const DELETE = appTokenRoute(dismissAiKeyFailureNotice);
