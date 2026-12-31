import { appTokenRoute } from "@/lib/http";
import { sendScreenshot } from "@/lib/screenshot-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(sendScreenshot);
