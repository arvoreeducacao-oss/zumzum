import { appRoute } from "@/lib/http";
import { putMeetingInFolder } from "@/lib/personal-folder-handlers";

export const dynamic = "force-dynamic";

export const POST = appRoute(putMeetingInFolder);
