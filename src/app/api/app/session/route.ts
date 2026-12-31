import { appMirrorUrl, appSessionCookie, appSessionKey, signAppGrant, verifyAppGrant } from "@/lib/app-session";
import { allowedDomains } from "@/lib/config";
import { getPool } from "@/lib/db";
import { HttpError } from "@/lib/errors";
import { errorResponse, json } from "@/lib/http";
import { findAppSessionUser, resolveDevice } from "@/lib/users";

export const dynamic = "force-dynamic";

function mirrorOrThrow(): { appUrl: string; key: Buffer } {
  const appUrl = appMirrorUrl();
  const key = appSessionKey();
  if (!appUrl || !key) throw new HttpError(404, "mirror-off", "Este servidor não abre o site dentro do app.");
  return { appUrl, key };
}

export async function POST(request: Request): Promise<Response> {
  try {
    const { appUrl, key } = mirrorOrThrow();
    const device = await resolveDevice(getPool(), request.headers, allowedDomains(), "app");
    if (!device) throw new HttpError(401, "unauthenticated", "Token de dispositivo ausente, inválido ou revogado.");
    const code = signAppGrant("code", device.tokenId, Date.now(), key);
    return json({ url: `${appUrl}/api/app/session?code=${encodeURIComponent(code)}` });
  } catch (error) {
    return errorResponse(error);
  }
}

export async function GET(request: Request): Promise<Response> {
  try {
    const { appUrl, key } = mirrorOrThrow();
    const now = Date.now();
    const tokenId = verifyAppGrant("code", new URL(request.url).searchParams.get("code"), now, key);
    const user = tokenId ? await findAppSessionUser(getPool(), tokenId, allowedDomains()) : null;
    if (!tokenId || !user) throw new HttpError(401, "unauthenticated", "Este link de entrada venceu. Abra o app de novo.");
    return new Response(null, {
      status: 303,
      headers: {
        location: `${appUrl}/`,
        "set-cookie": appSessionCookie(signAppGrant("session", tokenId, now, key), appUrl.startsWith("https://")),
        "cache-control": "no-store",
      },
    });
  } catch (error) {
    return errorResponse(error);
  }
}
