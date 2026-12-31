import { appDeviceRoute } from "@/lib/http";
import { removeDevice } from "@/lib/linked-device-handlers";

export const dynamic = "force-dynamic";

export const DELETE = appDeviceRoute(removeDevice);
