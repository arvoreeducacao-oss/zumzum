import { appRoute, json } from "@/lib/http";
import { markTourSeen } from "@/lib/preferences";

export const dynamic = "force-dynamic";

export const POST = appRoute(async ({ user, pool }) => {
  await markTourSeen(pool, user.id);
  return json({ ok: true });
});
