import { appTokenRoute } from "@/lib/http";
import { disconnectCalendar } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

export const DELETE = appTokenRoute(disconnectCalendar);
