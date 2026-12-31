import { appTokenRoute } from "@/lib/http";
import { archiveTeam, loadTeamPage, updateTeam } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(loadTeamPage);
export const PATCH = appTokenRoute(updateTeam);
export const DELETE = appTokenRoute(archiveTeam);
