import { readOwnKey, saveOwnKey } from "@/lib/e2e-key-handlers";
import { extRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = extRoute(readOwnKey, "app");
export const PUT = extRoute(saveOwnKey, "app");
