import { browserSessionRoute, removeBrowser } from "@/lib/browser-device-handlers";

export const dynamic = "force-dynamic";

export const DELETE = browserSessionRoute(removeBrowser);
