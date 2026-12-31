import { appRoute } from "@/lib/http";
import { archiveTeam, updateTeam } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const PATCH = appRoute(updateTeam);
export const DELETE = appRoute(archiveTeam);
