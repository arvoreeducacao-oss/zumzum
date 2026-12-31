import { appDeviceRoute } from "@/lib/http";
import { readDevices } from "@/lib/linked-device-handlers";

export const dynamic = "force-dynamic";

export const GET = appDeviceRoute(readDevices);
