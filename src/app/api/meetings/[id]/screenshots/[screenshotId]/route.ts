import { appRoute } from "@/lib/http";
import { sendScreenshot } from "@/lib/screenshot-handlers";

export const dynamic = "force-dynamic";

export const GET = appRoute(sendScreenshot);
