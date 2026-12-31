import { appRoute } from "@/lib/http";
import { deleteFolder, renameFolder } from "@/lib/personal-folder-handlers";

export const dynamic = "force-dynamic";

export const PATCH = appRoute(renameFolder);
export const DELETE = appRoute(deleteFolder);
