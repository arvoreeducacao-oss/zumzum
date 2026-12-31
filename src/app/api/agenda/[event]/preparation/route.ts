import { appRoute } from "@/lib/http";
import { putPreparation } from "@/lib/preparation-handlers";

export const dynamic = "force-dynamic";

export const PUT = appRoute<{ event: string }>(putPreparation);
