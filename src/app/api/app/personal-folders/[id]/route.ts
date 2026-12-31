import { appTokenRoute } from "@/lib/http";
import { deleteFolder, renameFolder } from "@/lib/personal-folder-handlers";

export const dynamic = "force-dynamic";

export const PATCH = appTokenRoute(renameFolder);
export const DELETE = appTokenRoute(deleteFolder);
