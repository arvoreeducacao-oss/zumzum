import { createAssistantToken, listAssistantTokens } from "@/lib/assistant-token-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute(listAssistantTokens);

export const POST = appRoute(createAssistantToken);
