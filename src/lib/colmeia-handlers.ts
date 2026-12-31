import { COLMEIA_APP_BODY_BYTES, forwardSealedTranscript, parseAppLines, pendingSealedForColmeia } from "./colmeia";
import { badRequest } from "./errors";
import { json, readJsonBody, type AppRouteInput } from "./http";

export async function readColmeiaPending({ user, pool }: AppRouteInput<unknown>): Promise<Response> {
  return json({ meetings: await pendingSealedForColmeia(pool, user.id) });
}

export async function sendSealedToColmeia({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  const body = await readJsonBody(request, COLMEIA_APP_BODY_BYTES);
  if (typeof body.transcript !== "string") throw badRequest("Mande a transcrição em texto.", "bad-transcript");
  return json({ status: await forwardSealedTranscript(pool, user.id, params.id, body.transcript, {}, parseAppLines(body.lines)) });
}
