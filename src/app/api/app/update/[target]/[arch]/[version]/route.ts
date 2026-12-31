import { appReleaseFor } from "@/lib/app-release-channel";
import { isSafeVersion, isUpdaterTarget, updaterResponse } from "@/lib/app-releases";
import { publicBaseUrl } from "@/lib/config";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

const ARCHES = new Set(["aarch64", "x86_64"]);

export async function GET(request: Request, context: { params: Promise<{ target: string; arch: string; version: string }> }): Promise<Response> {
  const { target, arch, version } = await context.params;
  if (!isUpdaterTarget(target) || !ARCHES.has(arch) || !isSafeVersion(version)) {
    return json({ error: "bad-request", message: "Plataforma ou versão inválida." }, { status: 400 });
  }
  const release = await appReleaseFor(request);
  const manifest = updaterResponse(release, target, arch, version, publicBaseUrl(request));
  if (!manifest) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  return json(manifest, { headers: { "cache-control": "no-store" } });
}
