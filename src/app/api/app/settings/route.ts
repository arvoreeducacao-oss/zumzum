import { appTokenRoute } from "@/lib/http";
import { loadAppSettings } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(loadAppSettings);
