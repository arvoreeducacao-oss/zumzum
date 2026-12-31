import { firefoxAddonId, publicOrigin } from "@/lib/extension-packages";
import { currentFirefoxPackage, firefoxUpdateManifest } from "@/lib/firefox-package";

export const dynamic = "force-dynamic";

export async function GET(): Promise<Response> {
  const addonId = firefoxAddonId();
  const origin = publicOrigin();
  if (!addonId || !origin) return new Response("not found", { status: 404, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  const manifest = firefoxUpdateManifest(addonId, origin, await currentFirefoxPackage());
  return Response.json(manifest, { headers: { "cache-control": "no-store" } });
}
