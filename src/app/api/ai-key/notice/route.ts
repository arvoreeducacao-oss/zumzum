import { dismissAiKeyFailureNotice } from "@/lib/ai-key-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const DELETE = appRoute(dismissAiKeyFailureNotice);
