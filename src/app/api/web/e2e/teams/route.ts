import { browserRoute } from "@/lib/browser-device-handlers";
import { readTeamKeys } from "@/lib/e2e-meeting-handlers";

export const dynamic = "force-dynamic";

export const GET = browserRoute(readTeamKeys);
