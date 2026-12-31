import { notesRecipeHandler } from "@/lib/app-notes-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(notesRecipeHandler);
