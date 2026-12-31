import { appRoute } from "@/lib/http";
import { aliasesForViewer, saveAliasesForViewer } from "@/lib/user-aliases";

export const dynamic = "force-dynamic";

export const GET = appRoute(aliasesForViewer);

export const PUT = appRoute(saveAliasesForViewer);
