import { granolaPreviewForApp } from "@/lib/granola-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(granolaPreviewForApp);
