import { deleteAiKey, readAiKey, storeAiKey } from "@/lib/ai-key-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(readAiKey);

export const PUT = appTokenRoute(storeAiKey);

export const DELETE = appTokenRoute(deleteAiKey);
