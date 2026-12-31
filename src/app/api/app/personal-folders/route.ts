import { appTokenRoute } from "@/lib/http";
import { createFolderForViewer, listFolderChoicesForMeeting } from "@/lib/personal-folder-handlers";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(createFolderForViewer);
export const GET = appTokenRoute(listFolderChoicesForMeeting);
