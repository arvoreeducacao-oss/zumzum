import { appTokenRoute } from "@/lib/http";
import { receiveScreenshot } from "@/lib/screenshot-handlers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(receiveScreenshot);
