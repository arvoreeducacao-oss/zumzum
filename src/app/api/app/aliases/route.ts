import { appTokenRoute } from "@/lib/http";
import { aliasesForViewer, saveAliasesForViewer } from "@/lib/user-aliases";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute(aliasesForViewer);

export const PUT = appTokenRoute(saveAliasesForViewer);

export const POST = PUT;
