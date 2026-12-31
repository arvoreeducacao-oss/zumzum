import { browserSessionRoute } from "@/lib/browser-device-handlers";
import { readOwnKey } from "@/lib/e2e-key-handlers";

export const dynamic = "force-dynamic";

export const GET = browserSessionRoute(readOwnKey);
