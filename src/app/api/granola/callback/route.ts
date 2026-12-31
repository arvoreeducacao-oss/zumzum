import { timingSafeEqual } from "node:crypto";
import { decodeLogin, exchangeCode, GRANOLA_CALLBACK_PATH, granolaSealKey, GranolaRefusal, sealGrant } from "@/lib/granola/auth";
import { granolaClient } from "@/lib/granola/client";
import { saveGranolaLogin } from "@/lib/granola/imports";
import { openGranolaSession } from "@/lib/granola/mcp";
import { publicBaseUrl } from "@/lib/config";
import { appRoute } from "@/lib/http";

export const dynamic = "force-dynamic";

const LOGIN_COOKIE = "aveia_granola_login";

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
        "set-cookie": `${LOGIN_COOKIE}=; Path=/api/granola; Max-Age=0; HttpOnly; SameSite=Lax${secure}`,
        "cache-control": "no-store",
      },
    });
  const sealKey = granolaSealKey();
  if (!sealKey) return leave("/configuracoes/granola?erro=granola-indisponivel");
  const login = decodeLogin(cookieValue(request, LOGIN_COOKIE));
  const params = new URL(request.url).searchParams;
  if (!login || !sameState(params.get("state") ?? "", login.state)) return leave("/configuracoes/granola?erro=granola-sessao");
  const code = params.get("code");
  if (params.get("error") || !code) return leave("/configuracoes/granola?erro=granola-recusado");
  try {
    const grant = await exchangeCode(login, code, `${base}${GRANOLA_CALLBACK_PATH}`);
    const session = openGranolaSession(
      async () => grant.accessToken,
      async () => {
        throw new GranolaRefusal("revoked", "fresh-token-refused");
      },
    );
    const account = await granolaClient(session).account();
    await saveGranolaLogin(pool, user.id, account.email, sealGrant(grant, sealKey));
  } catch (error) {
    if (!(error instanceof GranolaRefusal)) throw error;
    return leave(`/configuracoes/granola?erro=${error.kind === "revoked" ? "granola-recusado" : "granola-fora"}`);
  }
  return leave("/configuracoes/granola");
});
