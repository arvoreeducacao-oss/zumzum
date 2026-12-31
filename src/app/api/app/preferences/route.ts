import { loadCapturePreferences, parseCapturePatch, saveCapturePreferences } from "@/lib/capture-preferences";
import { extRoute, json, readJsonBody } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = extRoute(async ({ user, pool }) => json({ capture: await loadCapturePreferences(pool, user.id) }), "app");

export const POST = extRoute(async ({ request, user, pool }) => {
  const patch = parseCapturePatch(await readJsonBody(request));
  return json({ capture: await saveCapturePreferences(pool, user.id, patch) });
}, "app");

export const PUT = POST;
