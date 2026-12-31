import { appTokenRoute } from "@/lib/http";
import { addTeamMember, removeTeamMember } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(addTeamMember);
export const DELETE = appTokenRoute(removeTeamMember);
