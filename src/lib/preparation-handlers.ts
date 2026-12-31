import { LIMITS } from "./config";
import { HttpError, notFound } from "./errors";
import { json, readJsonBody, type AppRouteInput } from "./http";
import { cleanPreparationInput, isCalendarEventId, savePreparation } from "./preparations";

export async function putPreparation({ request, user, params, pool }: AppRouteInput<{ event: string }>): Promise<Response> {
  if (!isCalendarEventId(params.event)) throw notFound("Não encontrei essa reunião na sua agenda.");
  const body = await readJsonBody(request, LIMITS.myNotesChars * 4 + 4096);
  const outcome = await savePreparation(pool, user.id, params.event, cleanPreparationInput(body));
  if (outcome === "recorded") throw new HttpError(409, "already-recorded", "Esta reunião já começou a ser gravada.");
  return json({ ok: true, savedAt: new Date().toISOString() });
}
