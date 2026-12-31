import { appRoute } from "@/lib/http";
import { addTeamMember, removeTeamMember } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const POST = appRoute(addTeamMember);
export const DELETE = appRoute(removeTeamMember);
