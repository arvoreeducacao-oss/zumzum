import { answerConnectorRequest } from "@/lib/connector-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute<{ id: string }>(answerConnectorRequest);
