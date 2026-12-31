import { badRequest, HttpError } from "./errors";
import { readBodyBytes, json, type AppRouteInput } from "./http";
import { loadOwnKey, requireEndToEnd } from "./e2e-keys";
import { deleteWebParts, listPendingWebMeetings, listWebParts, MAX_WEB_PART_BYTES, parseKeyVersion, parseWebPartAddress, parseWebPartsCursor, saveWebPart } from "./web-sealed-parts";

type PartParams = { id: string; kind: string; seq: string };

export async function readOwnPublicKey({ user, pool }: AppRouteInput<unknown>): Promise<Response> {
  requireEndToEnd(user);
  const key = await loadOwnKey(pool, user.id);
  if (!key) throw new HttpError(404, "no-key", "Abra o ZumZum no computador para criar a sua chave.");
  return json({ email: user.email, version: key.version, publicIdentity: key.publicIdentity, accountSignature: key.accountSignature, endorsement: key.endorsement });
}

export async function receiveWebPart({ request, user, params, pool }: AppRouteInput<PartParams>): Promise<Response> {
  requireEndToEnd(user);
  const query = new URL(request.url).searchParams;
  const address = parseWebPartAddress(params.kind, params.seq, query.get("source"));
  const keyVersion = parseKeyVersion(query.get("keyVersion"));
  const sealed = await readBodyBytes(request, MAX_WEB_PART_BYTES);
  if (sealed.byteLength === 0) throw badRequest("A parte chegou vazia.", "empty");
  await saveWebPart(pool, params.id, user, { ...address, keyVersion, sealed });
  return json({ ok: true });
}

export async function readWebParts({ request, user, params, pool }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const after = parseWebPartsCursor(new URL(request.url).searchParams.get("after"));
  return json(await listWebParts(pool, params.id, user.id, after));
}

export async function removeWebParts({ user, params, pool }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  return json({ deleted: await deleteWebParts(pool, params.id, user.id) });
}

export async function readPendingWebMeetings({ user, pool }: AppRouteInput<unknown>): Promise<Response> {
  requireEndToEnd(user);
  const items = await listPendingWebMeetings(pool, user.id);
  return json({ meetingIds: items.map((item) => item.meetingId), items });
}
