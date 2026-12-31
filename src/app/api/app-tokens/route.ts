import { appRoute, json, readJsonBody } from "@/lib/http";
import { createDeviceToken, listDevices } from "@/lib/users";

export const dynamic = "force-dynamic";

const DEFAULT_LABEL = "App no computador";

export const GET = appRoute(async ({ user, pool }) => json({ tokens: await listDevices(pool, user.id, "app") }));

export const POST = appRoute(async ({ request, user, pool }) => {
  const body = await readJsonBody(request);
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : DEFAULT_LABEL;
  const created = await createDeviceToken(pool, user.id, label, "app");
  return json({ token: created.token, entry: created.device }, { status: 201 });
});
