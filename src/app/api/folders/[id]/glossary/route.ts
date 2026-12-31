import { appRoute } from "@/lib/http";
import { addTeamTerm, listTeamTerms } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const GET = appRoute(listTeamTerms);
export const POST = appRoute(addTeamTerm);
