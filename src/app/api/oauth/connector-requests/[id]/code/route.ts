import { finishConnectorRequest } from "@/lib/connector-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appRoute<{ id: string }>(finishConnectorRequest);
