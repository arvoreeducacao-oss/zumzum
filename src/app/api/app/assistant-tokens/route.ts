import { createAssistantToken, listAssistantTokensForApp } from "@/lib/assistant-token-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(listAssistantTokensForApp);

export const POST = appTokenRoute(createAssistantToken);
