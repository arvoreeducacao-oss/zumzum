import {
  answerLink,
  approveLink,
  cancelLink,
  claimLink,
  createLink,
  currentLink,
  missLink,
  parseApproval,
  parseLinkInput,
  parseNonce,
  revealLink,
} from "./device-links";
import { requireEndToEnd } from "./e2e-keys";
import { notFound } from "./errors";
import { isUuid, json, readJsonBody, type AppDeviceRouteInput } from "./http";

type LinkInput = AppDeviceRouteInput<{ id: string }>;

function linkId(params: { id: string }): string {
  if (!isUuid(params.id)) throw notFound("Esse pedido não está mais aberto. Peça de novo no computador novo.");
  return params.id.toLowerCase();
}

export async function readLink({ user, pool, deviceId }: AppDeviceRouteInput<Record<string, string>>): Promise<Response> {
  requireEndToEnd(user);
  return json({ link: await currentLink(pool, user.id, deviceId) });
}

export async function startLink({ request, user, pool, deviceId }: AppDeviceRouteInput<Record<string, string>>): Promise<Response> {
  requireEndToEnd(user);
  const input = parseLinkInput(await readJsonBody(request));
  return json({ link: await createLink(pool, user.id, deviceId, input) }, { status: 201 });
}

export async function answerLinkRequest({ request, user, pool, deviceId, params }: LinkInput): Promise<Response> {
  requireEndToEnd(user);
  const id = linkId(params);
  return json({ link: await answerLink(pool, user.id, deviceId, id, parseNonce(await readJsonBody(request))) });
}

export async function revealLinkCode({ request, user, pool, deviceId, params }: LinkInput): Promise<Response> {
  requireEndToEnd(user);
  const id = linkId(params);
  return json({ link: await revealLink(pool, user.id, deviceId, id, parseNonce(await readJsonBody(request))) });
}

export async function reportWrongCode({ user, pool, deviceId, params }: LinkInput): Promise<Response> {
  requireEndToEnd(user);
  return json(await missLink(pool, user.id, deviceId, linkId(params)));
}

export async function approveLinkRequest({ request, user, pool, deviceId, params }: LinkInput): Promise<Response> {
  requireEndToEnd(user);
  const id = linkId(params);
  await approveLink(pool, user.id, deviceId, id, parseApproval(await readJsonBody(request)));
  return json({ approved: true });
}

export async function cancelLinkRequest({ user, pool, params }: LinkInput): Promise<Response> {
  requireEndToEnd(user);
  await cancelLink(pool, user.id, linkId(params));
  return json({ cancelled: true });
}

export async function claimLinkKey({ user, pool, deviceId, params }: LinkInput): Promise<Response> {
  requireEndToEnd(user);
  return json(await claimLink(pool, user.id, deviceId, linkId(params)));
}
