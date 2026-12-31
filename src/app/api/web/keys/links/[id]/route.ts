import { browserRoute, cancelBrowserLink } from "@/lib/browser-device-handlers";

export const dynamic = "force-dynamic";

export const DELETE = browserRoute(cancelBrowserLink, "pending");
