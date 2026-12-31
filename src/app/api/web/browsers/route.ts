import { browserSessionRoute, readBrowsers } from "@/lib/browser-device-handlers";

export const dynamic = "force-dynamic";

export const GET = browserSessionRoute(readBrowsers);
