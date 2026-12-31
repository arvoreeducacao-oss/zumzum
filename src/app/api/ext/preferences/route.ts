import { loadCapturePreferences } from "@/lib/capture-preferences";
import { extensionPreflight, extRoute, json } from "@/lib/http";

export const dynamic = "force-dynamic";

export const OPTIONS = extensionPreflight;

export const GET = extRoute(async ({ user, pool }) => {
  const capture = await loadCapturePreferences(pool, user.id);
  return json({ consent: { message: capture.consentMessage, autoPostMeet: capture.consentAutoPostMeet } });
});
