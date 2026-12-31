import { appRoute } from "@/lib/http";
import { removeTeamTerm } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const DELETE = appRoute(removeTeamTerm);
