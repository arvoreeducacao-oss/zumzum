import { deleteAiKey, readAiKey, storeAiKey } from "@/lib/ai-key-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute(readAiKey);

export const PUT = appRoute(storeAiKey);

export const DELETE = appRoute(deleteAiKey);
