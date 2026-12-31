import { granolaDismissNotice } from "@/lib/granola-handlers";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const POST = appRoute(granolaDismissNotice);
