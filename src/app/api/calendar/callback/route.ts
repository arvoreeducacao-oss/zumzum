import { timingSafeEqual } from "node:crypto";
import { forgetAccess } from "@/lib/calendar/agenda";
import { saveConnection } from "@/lib/calendar/connections";
import { exchangeCode, GoogleRefusal, revokeGrant } from "@/lib/calendar/google";
import { seal } from "@/lib/calendar/seal";
import { CALENDAR_CALLBACK_PATH, CALENDAR_EVENTS_SCOPE, calendarSettings } from "@/lib/calendar/settings";
import { publicBaseUrl } from "@/lib/config";
import { syncDirectoryIfStale } from "@/lib/directory";
import { appRoute } from "@/lib/http";
import { setAvatar } from "@/lib/users";

export const dynamic = "force-dynamic";

const STATE_COOKIE = "aveia_calendar_state";

function cookieValue(request: Request, name: string): string {
  for (const piece of (request.headers.get("cookie") ?? "").split(";")) {
    const [key, ...rest] = piece.trim().split("=");
    if (key === name) return rest.join("=");
  }
  return "";
}

function sameState(left: string, right: string): boolean {
  const a = Buffer.from(left);
  const b = Buffer.from(right);
  return a.length > 0 && a.length === b.length && timingSafeEqual(a, b);
}

export const GET = appRoute(async ({ request, user, pool }) => {
  const base = publicBaseUrl(request);
  const secure = base.startsWith("https://") ? "; Secure" : "";
  const leave = (path: string) =>
    new Response(null, {
      status: 303,
      headers: {
        location: `${base}${path}`,
        "set-cookie": `${STATE_COOKIE}=; Path=/api/calendar; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
        "cache-control": "no-store",
      },
    });
  const settings = calendarSettings();
  if (!settings) return leave("/agenda?erro=indisponivel");
  const params = new URL(request.url).searchParams;
  if (!sameState(params.get("state") ?? "", cookieValue(request, STATE_COOKIE))) return leave("/agenda?erro=sessao");
  const code = params.get("code");
  if (params.get("error") || !code) return leave("/agenda?erro=recusado");
  let grant;
  try {
    grant = await exchangeCode(settings, code, `${base}${CALENDAR_CALLBACK_PATH}`);
  } catch (error) {
    if (!(error instanceof GoogleRefusal)) throw error;
    return leave("/agenda?erro=google");
  }
  const refuse = async (path: string) => {
    await revokeGrant(grant.refreshToken ?? grant.accessToken);
    return leave(path);
  };
  if (grant.email !== user.email) return refuse("/agenda?erro=outra-conta");
  if (!grant.scopes.includes(CALENDAR_EVENTS_SCOPE)) return refuse("/agenda?erro=sem-permissao");
  if (!grant.refreshToken) return refuse("/agenda?erro=google");
  await saveConnection(pool, user.id, grant.email, seal(grant.refreshToken, settings.sealKey));
  if (grant.picture) await setAvatar(pool, user.id, grant.picture);
  forgetAccess(user.id);
  void syncDirectoryIfStale(pool, { token: grant.accessToken, scopes: grant.scopes });
  return leave("/");
});
