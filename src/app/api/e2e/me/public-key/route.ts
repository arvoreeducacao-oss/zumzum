import { appRoute } from "@/lib/http";
import { readOwnPublicKey } from "@/lib/web-sealed-handlers";

export const dynamic = "force-dynamic";

export const GET = appRoute(readOwnPublicKey);
