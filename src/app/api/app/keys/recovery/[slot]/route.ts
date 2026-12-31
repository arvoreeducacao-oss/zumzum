import { spendRecoveryWrap } from "@/lib/e2e-key-handlers";
import { appTokenRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const DELETE = appTokenRoute(spendRecoveryWrap);
