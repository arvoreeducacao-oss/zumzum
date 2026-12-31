import { readRecoveryWraps, saveRecoveryWraps } from "@/lib/e2e-key-handlers";
import { extRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = extRoute(readRecoveryWraps, "app");
export const PUT = extRoute(saveRecoveryWraps, "app");
