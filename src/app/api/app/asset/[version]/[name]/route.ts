import { appReleaseFor } from "@/lib/app-release-channel";
import { currentAppRelease, isSafeAssetName, isSafeVersion, openAsset } from "@/lib/app-releases";
import { json } from "@/lib/http";

export const dynamic = "force-dynamic";

export async function GET(request: Request, context: { params: Promise<{ version: string; name: string }> }): Promise<Response> {
  const { version, name } = await context.params;
  if (!isSafeVersion(version) || !isSafeAssetName(name)) {
    return json({ error: "bad-request", message: "Arquivo inválido." }, { status: 400 });
  }
  const latest = await currentAppRelease();
  const open = latest?.version === version;
  const release = open ? latest : await appReleaseFor(request);
  if (!release || release.version !== version) {
    return json({ error: "not-found", message: "Essa versão do app não está disponível neste servidor." }, { status: 404 });
  }
  const opened = await openAsset(release, name);
  if (!opened) return json({ error: "not-found", message: "Arquivo não encontrado nesta versão." }, { status: 404 });
  if (opened.kind === "redirect") return Response.redirect(opened.url, 302);
  const headers = new Headers({
    "content-type": "application/octet-stream",
    "content-disposition": `attachment; filename="${name}"`,
    "cache-control": open ? "public, max-age=3600" : "private, no-store",
  });
  if (opened.size !== null) headers.set("content-length", String(opened.size));
  return new Response(opened.body, { headers });
}
