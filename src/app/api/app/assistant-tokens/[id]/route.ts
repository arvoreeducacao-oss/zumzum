import { revokeAssistantToken } from "@/lib/assistant-token-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const DELETE = appTokenRoute<{ id: string }>(revokeAssistantToken);
