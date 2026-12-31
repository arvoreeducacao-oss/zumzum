import { readLegacyList } from "@/lib/e2e-legacy-handlers";
import { extRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = extRoute(readLegacyList, "app");
