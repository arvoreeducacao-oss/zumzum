import { appRoute } from "@/lib/http";
import { createTeam } from "@/lib/team-handlers";

export const dynamic = "force-dynamic";

export const POST = appRoute(createTeam);
