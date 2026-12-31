import { appTokenRoute } from "@/lib/http";
import { putPreparation } from "@/lib/preparation-handlers";

export const dynamic = "force-dynamic";

export const PUT = appTokenRoute<{ event: string }>(putPreparation);
