import { notFound } from "@/lib/errors";
import { appRoute, isUuid, json } from "@/lib/http";
import { revokeDevice } from "@/lib/users";

export const dynamic = "force-dynamic";

export const DELETE = appRoute<{ id: string }>(async ({ user, params, pool }) => {
  if (!isUuid(params.id) || !(await revokeDevice(pool, user.id, params.id, "app"))) {
    throw notFound("Não encontrei esse app.");
  }
  return json({ ok: true });
});
