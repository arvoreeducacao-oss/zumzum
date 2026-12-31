import { readPeopleKeys } from "@/lib/e2e-key-handlers";
import { extRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = extRoute(readPeopleKeys, "app");
