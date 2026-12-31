import { appTokenRoute } from "@/lib/http";
import { setDefaultTeam } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

export const PUT = appTokenRoute(setDefaultTeam);
