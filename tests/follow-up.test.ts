import { describe, expect, it } from "vitest";
import { buildFollowUpPrompt, draftFollowUp, parseFollowUp } from "@/lib/notes/follow-up";

const notes = { summary: "Fechamos o piloto.", sections: [{ title: "Decisões", items: [{ text: "Piloto em março.", mine: false }] }], templateName: "x", model: "y", tasks: [{ id: "0123456789abcdef", text: "Mandar a proposta", owner: "Caio", kind: "explicit" as const, mine: false }] };

describe("rascunho de e-mail", () => {
  it("separa assunto e corpo, e aguenta resposta sem assunto", () => {
    expect(parseFollowUp("Assunto: Próximos passos do piloto\n\nOi, pessoal.\nObrigada.")).toEqual({ subject: "Próximos passos do piloto", body: "Oi, pessoal.\nObrigada." });
    expect(parseFollowUp("Oi, pessoal.")).toEqual({ subject: "", body: "Oi, pessoal." });
  });

  it("o prompt leva só as notas e as tarefas, marcadas como dado", async () => {
    const prompt = buildFollowUpPrompt({ title: "Piloto", ownerName: "Lia Moreira", notes });
    expect(prompt).toContain("<notas>");
    expect(prompt).toContain("- Mandar a proposta (com Caio)");
    let seen = "";
    const draft = await draftFollowUp({ title: "Piloto", ownerName: "Lia Moreira", notes }, { generate: async ({ prompt: given }) => ((seen = given), "Assunto: Piloto\n\nCorpo") });
    expect(seen).toBe(prompt);
    expect(draft).toEqual({ subject: "Piloto", body: "Corpo" });
  });
});
