import { randomBytes } from "node:crypto";
import { consentUrl } from "@/lib/calendar/google";
import { CALENDAR_CALLBACK_PATH, calendarSettings } from "@/lib/calendar/settings";
import { publicBaseUrl } from "@/lib/config";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute(async ({ request, user }) => {
  const base = publicBaseUrl(request);
  const settings = calendarSettings();
  if (!settings) return Response.redirect(`${base}/agenda?erro=indisponivel`, 303);
  const state = randomBytes(24).toString("base64url");
  const secure = base.startsWith("https://") ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      location: consentUrl(settings, `${base}${CALENDAR_CALLBACK_PATH}`, state, user.email),
      "set-cookie": `aveia_calendar_state=${state}; Path=/api/calendar; Max-Age=600; HttpOnly; SameSite=Lax${secure}`,
      "cache-control": "no-store",
    },
  });
});
