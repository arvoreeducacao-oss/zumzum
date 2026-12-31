import { readConnectorsForApp } from "@/lib/connector-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(readConnectorsForApp);
