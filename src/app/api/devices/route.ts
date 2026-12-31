import { publicBaseUrl } from "@/lib/config";
import { appRoute, json, readJsonBody } from "@/lib/http";
import { createDeviceToken, listDevices } from "@/lib/users";

export const dynamic = "force-dynamic";

export const GET = appRoute(async ({ user, pool }) => json({ devices: await listDevices(pool, user.id) }));

export const POST = appRoute(async ({ request, user, pool }) => {
  const body = await readJsonBody(request);
  const label = typeof body.label === "string" && body.label.trim() ? body.label.trim() : "Extensão do navegador";
  const created = await createDeviceToken(pool, user.id, label);
  return json(
    { token: created.token, device: created.device, email: user.email, baseUrl: publicBaseUrl(request) },
    { status: 201 },
  );
});
