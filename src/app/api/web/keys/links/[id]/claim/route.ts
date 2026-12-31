import { browserRoute, claimBrowserLink } from "@/lib/browser-device-handlers";

export const dynamic = "force-dynamic";

export const POST = browserRoute(claimBrowserLink, "pending");
