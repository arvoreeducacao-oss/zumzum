import { describe, expect, it } from "vitest";
import {
  deriveNameFromEmail,
  extractBearerToken,
  generateDeviceToken,
  hashDeviceToken,
  resolveProxyIdentity,
} from "@/lib/identity";

const DOMAINS = ["exemplo.com", "parceira.com.br"];
const production = { allowedDomains: DOMAINS, nodeEnv: "production" };

describe("identidade pelo header do proxy", () => {
  it("aceita e-mail dos domínios aceitos", () => {
    expect(resolveProxyIdentity(new Headers({ "x-auth-request-email": "Lia.Moreira@Exemplo.com" }), production)).toEqual({
      email: "lia.moreira@exemplo.com",
      preferredName: null,
    });
    expect(
      resolveProxyIdentity(new Headers({ "x-auth-request-email": "rafa@parceira.com.br" }), production)?.email,
    ).toBe("rafa@parceira.com.br");
  });

  it("recusa domínio de fora, valores múltiplos e lixo", () => {
    for (const value of [
      "alguem@gmail.com",
      "a@exemplo.com, b@gmail.com",
      "a@exemplo.com b@exemplo.com",
      "a@exemplo.com.evil.com",
      "@exemplo.com",
      "exemplo.com",
      "a@@exemplo.com",
    ]) {
      expect(resolveProxyIdentity(new Headers({ "x-auth-request-email": value }), production), value).toBeNull();
    }
  });

  it("sem header devolve nulo em produção, mesmo com AVEIA_DEV_EMAIL", () => {
    expect(resolveProxyIdentity(new Headers(), { ...production, devEmail: "dev@exemplo.com" })).toBeNull();
  });

  it("sem header usa a identidade de desenvolvimento fora de produção", () => {
    expect(
      resolveProxyIdentity(new Headers(), { allowedDomains: DOMAINS, nodeEnv: "development", devEmail: "dev@exemplo.com" }),
    ).toEqual({ email: "dev@exemplo.com", preferredName: null });
  });

  it("identidade de desenvolvimento fora do domínio não vale", () => {
    expect(
      resolveProxyIdentity(new Headers(), { allowedDomains: DOMAINS, nodeEnv: "development", devEmail: "dev@gmail.com" }),
    ).toBeNull();
  });

  it("header inválido não cai para a identidade de desenvolvimento", () => {
    expect(
      resolveProxyIdentity(new Headers({ "x-auth-request-email": "alguem@gmail.com" }), {
        allowedDomains: DOMAINS,
        nodeEnv: "development",
        devEmail: "dev@exemplo.com",
      }),
    ).toBeNull();
  });

  it("um bearer não vira identidade nas rotas normais", () => {
    const headers = new Headers({ authorization: `Bearer ${generateDeviceToken()}` });
    expect(resolveProxyIdentity(headers, production)).toBeNull();
  });

  it("usa o nome preferido quando ele é texto simples", () => {
    const headers = new Headers({
      "x-auth-request-email": "lia@exemplo.com",
      "x-auth-request-preferred-username": "Lia Moreira",
    });
    expect(resolveProxyIdentity(headers, production)?.preferredName).toBe("Lia Moreira");
    headers.set("x-auth-request-preferred-username", "lia@exemplo.com");
    expect(resolveProxyIdentity(headers, production)?.preferredName).toBeNull();
  });
});

describe("token de dispositivo", () => {
  it("só lê o header Authorization com o formato do ZumZum", () => {
    const token = generateDeviceToken();
    expect(extractBearerToken(new Headers({ authorization: `Bearer ${token}` }))).toBe(token);
    expect(extractBearerToken(new Headers({ authorization: `bearer ${token}` }))).toBe(token);
    expect(extractBearerToken(new Headers({ authorization: token }))).toBeNull();
    expect(extractBearerToken(new Headers({ authorization: "Bearer qualquer-coisa" }))).toBeNull();
    expect(extractBearerToken(new Headers({ authorization: "Basic abc" }))).toBeNull();
    expect(extractBearerToken(new Headers({ "x-auth-request-email": "lia@exemplo.com" }))).toBeNull();
  });

  it("gera tokens diferentes e guarda só o hash", () => {
    const first = generateDeviceToken();
    const second = generateDeviceToken();
    expect(first).not.toBe(second);
    expect(hashDeviceToken(first)).toMatch(/^[0-9a-f]{64}$/);
    expect(hashDeviceToken(first)).not.toContain(first.slice(6));
    expect(hashDeviceToken(first)).toBe(hashDeviceToken(first));
  });
});

describe("nome derivado do e-mail", () => {
  it("separa por ponto e capitaliza", () => {
    expect(deriveNameFromEmail("lia.moreira@exemplo.com")).toBe("Lia Moreira");
    expect(deriveNameFromEmail("caio@exemplo.com")).toBe("Caio");
    expect(deriveNameFromEmail("rafa_lima2@exemplo.com")).toBe("Rafa Lima2");
  });
});
