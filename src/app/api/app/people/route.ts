import { appTokenRoute } from "@/lib/http";
import { searchPeopleForViewer } from "@/lib/meeting-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(searchPeopleForViewer);
