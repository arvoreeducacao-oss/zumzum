import { appTokenRoute } from "@/lib/http";
import { readPendingWebMeetings } from "@/lib/web-sealed-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(readPendingWebMeetings);
