import { describe, expect, it } from "vitest";
import { DEFAULT_LOGOUT_URL, logoutUrl } from "@/lib/config";

describe("endereço do botão Sair", () => {
  it("sem configuração usa o do oauth2-proxy", () => {
    expect(logoutUrl({})).toBe(DEFAULT_LOGOUT_URL);
    expect(logoutUrl({ AVEIA_LOGOUT_URL: "  " })).toBe(DEFAULT_LOGOUT_URL);
  });

  it("aceita caminho do próprio site e endereço https", () => {
    expect(logoutUrl({ AVEIA_LOGOUT_URL: "/sair?rd=/" })).toBe("/sair?rd=/");
    expect(logoutUrl({ AVEIA_LOGOUT_URL: "https://login.exemplo.com/oauth2/sign_out" })).toBe("https://login.exemplo.com/oauth2/sign_out");
  });

  it("recusa endereço que não é caminho nem https", () => {
    for (const value of ["javascript:alert(1)", "//evil.example/x", "/\\evil.example", "http://login.exemplo.com/sair", "sair"]) {
      expect(logoutUrl({ AVEIA_LOGOUT_URL: value })).toBe(DEFAULT_LOGOUT_URL);
    }
  });
});
