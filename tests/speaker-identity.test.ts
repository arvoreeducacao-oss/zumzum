import { describe, expect, it } from "vitest";
import { aliasKey, matchDirectoryUser, outranks, plainPersonName, resolveSpeakerIdentity } from "@/lib/notes/speaker-identity";

const lia = { id: "u-lia", name: "Lia Moreira", email: "lia.moreira@exemplo.com" };
const caio = { id: "u-caio", name: "Caio Tavares", email: "caio.tavares@exemplo.com" };
const caioXara = { id: "u-caio-2", name: "Caio  Távares", email: "caio.outro@exemplo.com" };

describe("quem fala vira uma pessoa", () => {
  it("autor do chat do Meet casa pelo nome completo ou pelo apelido aprendido no Slack", () => {
    const falcone = { id: "u-falcone", name: "Ricardo Falcone", email: "ricardo.falcone@exemplo.com", aliases: [aliasKey("Falcone")] };
    expect(resolveSpeakerIdentity({ speaker: "Ricardo Falcone", origin: "meet" }, [lia, caio, falcone])).toMatchObject({ userId: "u-falcone", email: "ricardo.falcone@exemplo.com", userMatch: "name", origin: "meet" });
    expect(resolveSpeakerIdentity({ speaker: "Falcone", origin: "meet" }, [lia, falcone])).toMatchObject({ userId: "u-falcone", email: "ricardo.falcone@exemplo.com" });
  });

  it("nome do Meet com homônimo fica sem e-mail", () => {
    expect(resolveSpeakerIdentity({ speaker: "Caio Tavares", origin: "meet" }, [caio, caioXara])).toMatchObject({ userId: null, email: null, userMatch: null });
  });

  it("compara nome sem acento, sem maiúscula e sem espaço sobrando", () => {
    expect(plainPersonName("  Tainá   MOURA ")).toBe("taina moura");
  });

  it("casa pelo e-mail antes do nome", () => {
    expect(matchDirectoryUser({ name: "Outro Nome", email: " LIA.moreira@exemplo.com " }, [lia, caio])).toEqual({ user: lia, match: "email" });
  });

  it("e-mail de fora não cai em ninguém pelo nome", () => {
    expect(matchDirectoryUser({ name: "Lia Moreira", email: "lia@fora.test" }, [lia])).toBeNull();
  });

  it("sem e-mail, casa nome completo com uma pessoa só", () => {
    expect(matchDirectoryUser({ name: "lia moreira" }, [lia, caio])).toEqual({ user: lia, match: "name" });
    expect(matchDirectoryUser({ name: "Caio Tavares" }, [caio, caioXara])).toBeNull();
  });

  it("casa primeiro nome ou sobrenome quando só uma pessoa tem esse pedaço do nome", () => {
    expect(matchDirectoryUser({ name: "Lia" }, [lia, caio])).toEqual({ user: lia, match: "name" });
    expect(matchDirectoryUser({ name: "MOREIRA" }, [lia, caio])).toEqual({ user: lia, match: "name" });
    expect(matchDirectoryUser({ name: "Caio" }, [lia, caio, caioXara])).toBeNull();
    expect(matchDirectoryUser({ name: "Da" }, [{ id: "u-x", name: "Ana da Silva", email: "ana@exemplo.com" }])).toBeNull();
  });

  it("casa pelo apelido, com variação pequena de grafia", () => {
    const rui = { id: "u-rui", name: "Rui Prado", email: "rui@exemplo.com", aliases: [aliasKey("Ruizinho")] };
    expect(aliasKey("Jotta")).toBe(aliasKey("Jota"));
    expect(aliasKey("Thaynná")).toBe(aliasKey("Thaina"));
    expect(matchDirectoryUser({ name: "Ruizinnho" }, [lia, rui])).toEqual({ user: rui, match: "name" });
    const otherRui = { ...caio, aliases: [aliasKey("Ruizinho")] };
    expect(matchDirectoryUser({ name: "Ruizinho" }, [rui, otherRui])).toBeNull();
  });

  it("liga a pessoa que a IA escolheu da lista sem inventar e-mail de fora", () => {
    const identity = resolveSpeakerIdentity({ speaker: "Tavinho", origin: "ai", originalLabel: "Pessoa 1", userId: caio.id }, [lia, caio]);
    expect(identity).toMatchObject({ speaker: "Tavinho", userId: caio.id, email: caio.email, userMatch: "name" });
    const unknown = resolveSpeakerIdentity({ speaker: "Tavinho", origin: "ai", userId: "u-nao-existe" }, [lia, caio]);
    expect(unknown).toMatchObject({ userId: null, email: null });
  });

  it("nunca inventa e-mail", () => {
    const identity = resolveSpeakerIdentity({ speaker: "Bia", origin: "ai", originalLabel: "Pessoa 2" }, [lia, caio]);
    expect(identity).toEqual({ speaker: "Bia", originalLabel: "Pessoa 2", userId: null, email: null, origin: "ai", userMatch: null, meetParticipantId: null });
  });

  it("pega o e-mail do convidado da agenda com o mesmo nome", () => {
    const identity = resolveSpeakerIdentity({ speaker: "Caio Tavares", origin: "ai" }, [lia, caio], [{ name: "Caio Tavares", email: caio.email }]);
    expect(identity).toMatchObject({ userId: caio.id, email: caio.email, userMatch: "email" });
  });

  it("guarda o e-mail de quem é de fora sem ligar a um usuário", () => {
    const identity = resolveSpeakerIdentity({ speaker: "Rui Prado", origin: "manual", email: "Rui@Fora.test" }, [lia]);
    expect(identity).toMatchObject({ userId: null, email: "rui@fora.test", userMatch: null });
  });

  it("fonte mais fraca não passa por cima da mais forte nem da confirmação", () => {
    expect(outranks("ai", null)).toBe(true);
    expect(outranks("ai", { origin: "meet", confirmedAt: null })).toBe(false);
    expect(outranks("meet", { origin: "calendar", confirmedAt: null })).toBe(true);
    expect(outranks("meet", { origin: "meet", confirmedAt: null })).toBe(true);
    expect(outranks("meet", { origin: "ai", confirmedAt: new Date() })).toBe(false);
  });
});

describe("a speaker nobody in ZumZum knows by name", () => {
  const heloisa = { name: "Heloísa Bastos", email: "heloisa.bastos@exemplo.com" };
  const joao = { name: "João Prado", email: "joao.prado@exemplo.com" };
  const otherJoao = { name: "Joao Prado", email: "joao.b@exemplo.com" };

  it("gets the email from the Google directory when the full name is there once", () => {
    expect(resolveSpeakerIdentity({ speaker: "Heloísa Bastos", origin: "ai" }, [lia, caio], [], [heloisa, joao])).toMatchObject({
      userId: null,
      email: "heloisa.bastos@exemplo.com",
      userMatch: "name",
      origin: "ai",
    });
  });

  it("joins the ZumZum account when the directory email belongs to it, even with a shorter name in ZumZum", () => {
    const shortLia = { id: "u-lia", name: "Lia", email: "lia.moreira@exemplo.com" };
    expect(resolveSpeakerIdentity({ speaker: "Lia Moreira Santos", origin: "ai" }, [shortLia, caio], [], [{ name: "Lia Moreira Santos", email: "lia.moreira@exemplo.com" }])).toMatchObject({
      userId: "u-lia",
      email: "lia.moreira@exemplo.com",
    });
  });

  it("stays without an email when two people in the directory share the name", () => {
    expect(resolveSpeakerIdentity({ speaker: "João Prado", origin: "ai" }, [lia], [], [joao, otherJoao])).toMatchObject({ userId: null, email: null, userMatch: null });
  });

  it("trusts the calendar invite over the directory", () => {
    expect(resolveSpeakerIdentity({ speaker: "João Prado", origin: "ai" }, [lia], [{ name: "Joao Prado", email: "joao.b@exemplo.com" }], [joao, otherJoao])).toMatchObject({
      email: "joao.b@exemplo.com",
    });
  });

  it("keeps a ZumZum account found by name ahead of the directory", () => {
    expect(resolveSpeakerIdentity({ speaker: "Caio Tavares", origin: "ai" }, [lia, caio], [], [{ name: "Caio Tavares", email: "caio.t@exemplo.com" }])).toMatchObject({
      userId: "u-caio",
      email: "caio.tavares@exemplo.com",
    });
  });
});
