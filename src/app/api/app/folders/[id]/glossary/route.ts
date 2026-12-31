import { appTokenRoute } from "@/lib/http";
import { addTeamTerm, listTeamTerms } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(listTeamTerms);
export const POST = appTokenRoute(addTeamTerm);
