import { appRoute } from "@/lib/http";
import { receiveWebPart } from "@/lib/web-sealed-handlers";

export const dynamic = "force-dynamic";

export const PUT = appRoute<{ id: string; kind: string; seq: string }>(receiveWebPart);
