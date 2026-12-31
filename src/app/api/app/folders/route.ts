import { appTokenRoute } from "@/lib/http";
import { createTeam, listTeamsForApp } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(listTeamsForApp);
export const POST = appTokenRoute(createTeam);
