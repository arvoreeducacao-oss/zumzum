import { describe, expect, it } from "vitest";
import { aliasRedirectTarget } from "../src/lib/alias-redirect";

const env = {
  AVEIA_PUBLIC_URL: "https://new.example.com",
  AVEIA_PUBLIC_ALIASES: "https://old.example.dev,https://old.example.com.br",
  AVEIA_ALIAS_REDIRECT: "on",
};

function page(pathname: string, init: { host?: string; method?: string; accept?: string; search?: string } = {}) {
  return {
    method: init.method ?? "GET",
    headers: new Headers({ host: init.host ?? "old.example.dev", accept: init.accept ?? "text/html,application/xhtml+xml,*/*;q=0.8" }),
    pathname,
    search: init.search ?? "",
  };
}

describe("redirect from old addresses", () => {
  it("sends a page load on an old address to the main address with path and query", () => {
    expect(aliasRedirectTarget(page("/n/abc", { search: "?tab=notas" }), env)).toBe("https://new.example.com/n/abc?tab=notas");
    expect(aliasRedirectTarget(page("/", { host: "old.example.com.br" }), env)).toBe("https://new.example.com/");
  });

  it("keeps API, login, OAuth, health, static files and the extension connect page on the old address", () => {
    for (const path of ["/api/ext/captions", "/api/mcp", "/mcp", "/oauth2/callback", "/oauth/authorize", "/healthz", "/.well-known/oauth-authorization-server", "/_next/static/a.js", "/extensao/aveia-chrome.zip", "/configuracoes/extensao", "/conectar-extensao", "/atalho/x.shortcut", "/icon.svg", "/privacidade", "/manifest.webmanifest", "/pwa/icon-192.png", "/oauth/authorize/consent"]) {
      expect(aliasRedirectTarget(page(path), env)).toBeNull();
    }
  });

  it("only redirects GET and HEAD page loads", () => {
    expect(aliasRedirectTarget(page("/", { method: "POST" }), env)).toBeNull();
    expect(aliasRedirectTarget(page("/", { method: "HEAD" }), env)).toBe("https://new.example.com/");
    expect(aliasRedirectTarget(page("/", { accept: "application/json" }), env)).toBeNull();
    expect(aliasRedirectTarget(page("/", { accept: "" }), env)).toBeNull();
  });

  it("leaves the main address and unknown hosts alone", () => {
    expect(aliasRedirectTarget(page("/", { host: "new.example.com" }), env)).toBeNull();
    expect(aliasRedirectTarget(page("/", { host: "evil.example" }), env)).toBeNull();
  });

  it("is off unless turned on", () => {
    expect(aliasRedirectTarget(page("/"), { ...env, AVEIA_ALIAS_REDIRECT: "" })).toBeNull();
    expect(aliasRedirectTarget(page("/"), { ...env, AVEIA_ALIAS_REDIRECT: "off" })).toBeNull();
  });
});
