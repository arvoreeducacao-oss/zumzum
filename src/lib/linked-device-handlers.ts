import { parseLabel } from "./device-links";
import { requireEndToEnd } from "./e2e-keys";
import { badRequest, notFound } from "./errors";
import { isUuid, json, readJsonBody, type AppDeviceRouteInput } from "./http";
import { listLinkedDevices, nameCurrentDevice, unlinkDevice } from "./linked-devices";

export async function readDevices({ user, pool, deviceId }: AppDeviceRouteInput<Record<string, string>>): Promise<Response> {
  requireEndToEnd(user);
  return json({ devices: await listLinkedDevices(pool, user.id, deviceId) });
}

export async function nameThisDevice({ request, user, pool, deviceId }: AppDeviceRouteInput<Record<string, string>>): Promise<Response> {
  requireEndToEnd(user);
  const body = await readJsonBody(request);
  if (typeof body.label !== "string") throw badRequest("O nome do computador não veio no formato esperado.");
  await nameCurrentDevice(pool, user.id, deviceId, parseLabel(body.label));
  return json({ named: true });
}

export async function removeDevice({ user, pool, deviceId, params }: AppDeviceRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  if (!isUuid(params.id)) throw notFound("Esse aparelho já foi desligado.");
  await unlinkDevice(pool, user.id, deviceId, params.id.toLowerCase());
  return json({ unlinked: true });
}
