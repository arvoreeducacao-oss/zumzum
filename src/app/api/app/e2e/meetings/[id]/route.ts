import { readSealed, saveSealed } from "@/lib/e2e-meeting-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(readSealed);
export const PUT = appTokenRoute(saveSealed);
