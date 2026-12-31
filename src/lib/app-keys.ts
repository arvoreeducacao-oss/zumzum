import { requireEndToEnd } from "./e2e-keys";
import { elevenLabsModel, keytermsForUser } from "./elevenlabs";
import { HttpError } from "./errors";
import { json, readJsonBody, type AppRouteInput } from "./http";

type Env = Record<string, string | undefined>;

export const GATEWAY_BASE_URL = "https://ai-gateway.vercel.sh/v1";

export type AppKeys = { transcription: string; notes: string };

export function notesAppKey(env: Env = process.env): string | null {
  return env.AI_GATEWAY_API_KEY_NOTES_APP?.trim() || null;
}

export function appKeys(env: Env = process.env): AppKeys | null {
  const transcription = env.ELEVENLABS_APP_API_KEY?.trim();
  const notes = notesAppKey(env);
  return transcription && notes ? { transcription, notes } : null;
}

export function requireZeroRetention(value: unknown): void {
  if (value !== "zero") throw new HttpError(426, "update-required", "Atualize o ZumZum para gravar com criptografia de ponta a ponta.");
}

export async function appKeysHandler({ request, user }: AppRouteInput<unknown>): Promise<Response> {
  requireEndToEnd(user);
  const body = await readJsonBody(request);
  requireZeroRetention(body.retention);
  const keys = appKeys();
  if (!keys) throw new HttpError(503, "app-keys-unavailable", "A transcrição e o resumo no app ainda não estão configurados neste servidor.");
  return json({
    retention: "zero",
    transcription: { provider: "elevenlabs", apiKey: keys.transcription },
    notes: { provider: "ai-gateway", baseUrl: GATEWAY_BASE_URL, apiKey: keys.notes },
  });
}

export async function transcriptionRecipeHandler({ user, pool }: AppRouteInput<unknown>): Promise<Response> {
  requireEndToEnd(user);
  return json({ provider: "elevenlabs", retention: "zero", model: elevenLabsModel(), keyterms: await keytermsForUser(pool, user.id) });
}
