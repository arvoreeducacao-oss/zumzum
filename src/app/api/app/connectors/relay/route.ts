import { nextRelayJob } from "@/lib/connector-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";
export const maxDuration = 60;

export const GET = appTokenRoute(nextRelayJob);
