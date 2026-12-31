import { dismissAiKeyNotice, loadAiKeyStatus, removeAiKey, saveAiKey } from "./ai-keys";
import { json, readJsonBody, type AppRouteInput } from "./http";

type NoParams = Record<string, string>;

export async function readAiKey({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  return json(await loadAiKeyStatus(pool, user.id));
}

export async function storeAiKey({ request, user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const body = await readJsonBody(request);
  return json(await saveAiKey(pool, user.id, body.key));
}

export async function deleteAiKey({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  return json(await removeAiKey(pool, user.id));
}

export async function dismissAiKeyFailureNotice({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  await dismissAiKeyNotice(pool, user.id);
  return json({ ok: true });
}
