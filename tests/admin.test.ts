import { describe, expect, it } from "vitest";
import { adminEmails, isAdmin, requireAdmin } from "@/lib/admin";

const ENV = { AVEIA_ADMIN_EMAILS: " Lia.Moreira@exemplo.com , caio.tavares@exemplo.com,,nao-e-email " };

describe("admin", () => {
  it("lê a lista de e-mails, normaliza e descarta o que não é e-mail", () => {
    expect(adminEmails(ENV)).toEqual(["lia.moreira@exemplo.com", "caio.tavares@exemplo.com"]);
    expect(adminEmails({})).toEqual([]);
  });

  it("reconhece admin sem diferenciar maiúscula", () => {
    expect(isAdmin("LIA.moreira@exemplo.com", ENV)).toBe(true);
    expect(isAdmin("dani.prado@exemplo.com", ENV)).toBe(false);
    expect(isAdmin("lia.moreira@exemplo.com", {})).toBe(false);
  });

  it("recusa quem não é admin", () => {
    expect(() => requireAdmin({ email: "dani.prado@exemplo.com" }, ENV)).toThrow(/administra o ZumZum/);
    expect(() => requireAdmin({ email: "caio.tavares@exemplo.com" }, ENV)).not.toThrow();
  });
});
