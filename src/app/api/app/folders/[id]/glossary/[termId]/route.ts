import { appTokenRoute } from "@/lib/http";
import { removeTeamTerm } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const DELETE = appTokenRoute(removeTeamTerm);
