import { browserRoute } from "@/lib/browser-device-handlers";
import { readSealedList } from "@/lib/e2e-meeting-handlers";

export const dynamic = "force-dynamic";

export const GET = browserRoute(readSealedList);
