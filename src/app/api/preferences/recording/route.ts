import { elevenLabsSettings } from "@/lib/elevenlabs";
import { badRequest } from "@/lib/errors";
import { appRoute, json, readJsonBody } from "@/lib/http";
import { loadPreferences, parsePreferences, savePreferences } from "@/lib/preferences";

export const dynamic = "force-dynamic";

export const GET = appRoute(async ({ user, pool }) =>
  json({ preferences: await loadPreferences(pool, user.id), elevenLabsAvailable: elevenLabsSettings() !== null }),
);

export const PUT = appRoute(async ({ request, user, pool }) => {
  const preferences = parsePreferences(await readJsonBody(request));
  if (preferences.transcriber === "elevenlabs" && !elevenLabsSettings()) {
    throw badRequest("Este servidor não tem a ElevenLabs configurada.");
  }
  await savePreferences(pool, user.id, preferences);
  return json({ preferences });
});
