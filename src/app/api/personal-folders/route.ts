import { appRoute } from "@/lib/http";
import { createFolderForViewer, listFolderChoicesForMeeting } from "@/lib/personal-folder-handlers";

export const dynamic = "force-dynamic";

export const POST = appRoute(createFolderForViewer);
export const GET = appRoute(listFolderChoicesForMeeting);
