import { forgetGranola } from "@/lib/granola/imports";
import { granolaStatus } from "@/lib/granola-handlers";
import { appRoute, json } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute(granolaStatus);

export const DELETE = appRoute(async ({ user, pool }) => {
  await forgetGranola(pool, user.id);
  return json({ ok: true });
});
