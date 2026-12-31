import { readLink, startLink } from "@/lib/device-link-handlers";
import { appDeviceRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appDeviceRoute(readLink);
export const POST = appDeviceRoute(startLink);
