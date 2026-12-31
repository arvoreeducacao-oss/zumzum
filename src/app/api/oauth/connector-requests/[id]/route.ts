import { readConnectorRequest } from "@/lib/connector-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute<{ id: string }>(readConnectorRequest);
