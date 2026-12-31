import { granolaDismissNotice } from "@/lib/granola-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appTokenRoute(granolaDismissNotice);
