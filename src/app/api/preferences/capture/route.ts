import { loadCapturePreferences, parseCapturePatch, saveCapturePreferences } from "@/lib/capture-preferences";
import { appRoute, json, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute(async ({ user, pool }) => json({ capture: await loadCapturePreferences(pool, user.id) }));

export const PUT = appRoute(async ({ request, user, pool }) => {
  const patch = parseCapturePatch(await readJsonBody(request));
  return json({ capture: await saveCapturePreferences(pool, user.id, patch) });
});
