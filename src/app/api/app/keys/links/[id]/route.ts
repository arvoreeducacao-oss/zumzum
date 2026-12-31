import { cancelLinkRequest } from "@/lib/device-link-handlers";
import { appDeviceRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const DELETE = appDeviceRoute(cancelLinkRequest);
