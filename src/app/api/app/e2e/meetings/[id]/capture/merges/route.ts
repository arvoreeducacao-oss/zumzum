import { importedCaptureMerges } from "@/lib/e2e-meeting-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(importedCaptureMerges);
