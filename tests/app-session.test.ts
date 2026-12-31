import { describe, expect, it } from "vitest";
import {
  APP_SESSION_COOKIE,
  appMirrorUrl,
  appSessionKey,
  appSessionTokenId,
  configuredAppUrl,
  isPhoneAppSession,
  readCookie,
  signAppGrant,
  verifyAppGrant,
} from "@/lib/app-session";

const TOKEN_ID = "3f000000-0000-4000-8000-000000000001";
const NOW = 1_800_000_000_000;
const env = { AVEIA_APP_SESSION_KEY: "k".repeat(40), AVEIA_APP_URL: "https://app.aveia.exemplo.com/" };
const key = appSessionKey(env) as Buffer;

function cookieHeaders(value: string, extra: Record<string, string> = {}): Headers {
  return new Headers({ cookie: `outro=1; ${APP_SESSION_COOKIE}=${value}`, ...extra });
}

describe("chave e endereço do espelho", () => {
  it("sem chave nenhuma o espelho fica desligado", () => {
    expect(appSessionKey({})).toBeNull();
    expect(appMirrorUrl({ AVEIA_APP_URL: "https://app.aveia.exemplo.com" })).toBeNull();
  });

  it("deriva a chave de AVEIA_TOKEN_KEY quando não há chave própria", () => {
    const derived = appSessionKey({ AVEIA_TOKEN_KEY: "abc" });
    expect(derived).not.toBeNull();
    expect(derived?.equals(appSessionKey({ AVEIA_TOKEN_KEY: "abc" }) as Buffer)).toBe(true);
    expect(derived?.equals(appSessionKey({ AVEIA_TOKEN_KEY: "abd" }) as Buffer)).toBe(false);
  });

  it("recusa chave própria curta", () => {
    expect(appSessionKey({ AVEIA_APP_SESSION_KEY: "curta" })).toBeNull();
  });

  it("só aceita https ou http local como endereço", () => {
    expect(configuredAppUrl(env)).toBe("https://app.aveia.exemplo.com");
    expect(configuredAppUrl({ AVEIA_APP_URL: "http://localhost:3002" })).toBe("http://localhost:3002");
    expect(configuredAppUrl({ AVEIA_APP_URL: "http://app.aveia.exemplo.com" })).toBeNull();
    expect(configuredAppUrl({ AVEIA_APP_URL: "nada" })).toBeNull();
  });
});

describe("sessão assinada", () => {
  it("devolve o id do token de uma sessão válida", () => {
    const session = signAppGrant("session", TOKEN_ID, NOW, key);
    expect(verifyAppGrant("session", session, NOW + 1000, key)).toBe(TOKEN_ID);
  });

  it("recusa sessão vencida, adulterada ou assinada com outra chave", () => {
    const session = signAppGrant("session", TOKEN_ID, NOW, key);
    const thirtyOneDays = 31 * 24 * 60 * 60 * 1000;
    expect(verifyAppGrant("session", session, NOW + thirtyOneDays, key)).toBeNull();
    expect(verifyAppGrant("session", session.replace(TOKEN_ID, TOKEN_ID.replace("3f", "4f")), NOW, key)).toBeNull();
    expect(verifyAppGrant("session", session, NOW, appSessionKey({ AVEIA_APP_SESSION_KEY: "z".repeat(40) }))).toBeNull();
    expect(verifyAppGrant("session", session, NOW, null)).toBeNull();
  });

  it("código de entrada não vale como sessão e vence em um minuto", () => {
    const code = signAppGrant("code", TOKEN_ID, NOW, key);
    expect(verifyAppGrant("code", code, NOW + 30_000, key)).toBe(TOKEN_ID);
    expect(verifyAppGrant("code", code, NOW + 61_000, key)).toBeNull();
    expect(verifyAppGrant("session", code, NOW, key)).toBeNull();
  });
});

describe("sessão na requisição", () => {
  it("lê o cookie entre outros", () => {
    expect(readCookie(new Headers({ cookie: "a=1; b=2" }), "b")).toBe("2");
    expect(readCookie(new Headers(), "b")).toBeNull();
  });

  it("vale quando não há header do proxy de login", () => {
    const session = signAppGrant("session", TOKEN_ID, NOW, key);
    expect(appSessionTokenId(cookieHeaders(session), NOW, env)).toBe(TOKEN_ID);
  });

  it("é ignorada quando o header do proxy de login está presente", () => {
    const session = signAppGrant("session", TOKEN_ID, NOW, key);
    expect(appSessionTokenId(cookieHeaders(session, { "x-auth-request-email": "ana@exemplo.com" }), NOW, env)).toBeNull();
  });

  const PHONES = {
    android: "Mozilla/5.0 (Linux; Android 16; SM-S921B Build/BP2A; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Mobile Safari/537.36",
    iphone: "Mozilla/5.0 (iPhone; CPU iPhone OS 26_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148",
  };

  it.each(Object.entries(PHONES))("knows the phone app on %s, which keeps its own key", (_system, userAgent) => {
    const session = signAppGrant("session", TOKEN_ID, NOW, key);
    expect(isPhoneAppSession(cookieHeaders(session, { "user-agent": userAgent }), NOW, env)).toBe(true);
  });

  it("does not take the computer app or a phone browser for the phone app", () => {
    const session = signAppGrant("session", TOKEN_ID, NOW, key);
    const computer = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko)";
    expect(isPhoneAppSession(cookieHeaders(session, { "user-agent": computer }), NOW, env)).toBe(false);
    expect(isPhoneAppSession(cookieHeaders(session), NOW, env)).toBe(false);
    expect(isPhoneAppSession(new Headers({ "user-agent": PHONES.android, "x-auth-request-email": "ana@exemplo.com" }), NOW, env)).toBe(false);
  });
});
