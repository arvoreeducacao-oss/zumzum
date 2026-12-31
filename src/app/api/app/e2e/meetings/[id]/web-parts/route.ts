import { appTokenRoute } from "@/lib/http";
import { readWebParts, removeWebParts } from "@/lib/web-sealed-handlers";

export const dynamic = "force-dynamic";

export const GET = appTokenRoute<{ id: string }>(readWebParts);

export const DELETE = appTokenRoute<{ id: string }>(removeWebParts);
