import { startConnectorRequest } from "@/lib/connector-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appRoute(startConnectorRequest);
