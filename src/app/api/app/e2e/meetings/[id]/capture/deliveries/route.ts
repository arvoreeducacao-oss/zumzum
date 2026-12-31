import { saveCaptureDelivery } from "@/lib/e2e-meeting-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const PUT = appTokenRoute(saveCaptureDelivery);
