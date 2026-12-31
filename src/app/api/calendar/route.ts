import { appRoute } from "@/lib/http";
import { disconnectCalendar } from "@/lib/settings-handlers";

export const dynamic = "force-dynamic";

export const DELETE = appRoute(disconnectCalendar);
