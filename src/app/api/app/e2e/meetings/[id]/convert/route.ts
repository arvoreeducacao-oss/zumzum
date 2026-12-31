import { convertLegacy } from "@/lib/e2e-legacy-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(convertLegacy);
