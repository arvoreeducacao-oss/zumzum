import { authorizeUrl, encodeLogin, GRANOLA_CALLBACK_PATH, granolaClientId, granolaSealKey, GranolaRefusal, newLogin } from "@/lib/granola/auth";
import { publicBaseUrl } from "@/lib/config";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

export const GET = appRoute(async ({ request }) => {
  const base = publicBaseUrl(request);
  const back = (problem: string) => Response.redirect(`${base}/configuracoes/granola?erro=${problem}`, 303);
  if (!granolaSealKey()) return back("granola-indisponivel");
  const redirectUri = `${base}${GRANOLA_CALLBACK_PATH}`;
  let clientId: string;
  try {
    clientId = await granolaClientId(redirectUri);
  } catch (error) {
    if (!(error instanceof GranolaRefusal)) throw error;
    return back("granola-fora");
  }
  const login = newLogin(clientId);
  const secure = base.startsWith("https://") ? "; Secure" : "";
  return new Response(null, {
    status: 303,
    headers: {
      location: authorizeUrl(login, redirectUri),
      "set-cookie": `aveia_granola_login=${encodeLogin(login)}; Path=/api/granola; Max-Age=600; HttpOnly; SameSite=Lax${secure}`,
      "cache-control": "no-store",
    },
  });
});
