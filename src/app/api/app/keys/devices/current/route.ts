import { appDeviceRoute } from "@/lib/http";
import { nameThisDevice } from "@/lib/linked-device-handlers";

export const dynamic = "force-dynamic";

export const PUT = appDeviceRoute(nameThisDevice);
