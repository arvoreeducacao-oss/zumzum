import { approveLinkRequest } from "@/lib/device-link-handlers";
import { appDeviceRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const PUT = appDeviceRoute(approveLinkRequest);
