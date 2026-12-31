import { browserRoute, browserSessionRoute, readBrowserLink, startLinkFromBrowser } from "@/lib/browser-device-handlers";

export const dynamic = "force-dynamic";

export const GET = browserRoute(readBrowserLink, "pending");
export const POST = browserSessionRoute(startLinkFromBrowser);
