import { appTokenRoute } from "@/lib/http";
import { takeMeetingOutOfFolder } from "@/lib/personal-folder-handlers";

export const dynamic = "force-dynamic";

export const DELETE = appTokenRoute(takeMeetingOutOfFolder);
