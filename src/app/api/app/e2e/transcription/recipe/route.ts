import { transcriptionRecipeHandler } from "@/lib/app-keys";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(transcriptionRecipeHandler);
