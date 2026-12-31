import { revokeAssistantToken } from "@/lib/assistant-token-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const DELETE = appRoute<{ id: string }>(revokeAssistantToken);
