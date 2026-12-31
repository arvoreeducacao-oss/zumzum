import { describe, expect, it } from "vitest";
import { buildNoteMarkdown } from "@/lib/note-markdown";

const generated = {
  summary: "A equipe decidiu seguir com o piloto.",
  sections: [
    { title: "Decisões", items: [{ text: "seguir com o piloto", mine: true }, { text: "rever em março", mine: false }] },
    { title: "Riscos", items: [] },
    { title: "Próximos passos", items: [{ text: "Lia manda o convite", mine: false }] },
  ],
  templateName: "Reunião de time",
  model: "fake",
};

describe("markdown da nota para o app", () => {
  it("monta título, resumo, seções com itens e pula seção vazia", () => {
    expect(buildNoteMarkdown("Roda de produto", { generated, myNotes: "" }, true)).toBe(
      [
        "# Roda de produto",
        "",
        "A equipe decidiu seguir com o piloto.",
        "",
        "## Decisões",
        "- seguir com o piloto",
        "- rever em março",
        "",
        "## Próximos passos",
        "- Lia manda o convite",
      ].join("\n"),
    );
  });

  it("anexa as anotações da pessoa como estão só quando ela pode lê-las", () => {
    const note = { generated, myNotes: "  rascunho\n- item cru  " };
    expect(buildNoteMarkdown("Roda", note, true).endsWith("## Minhas notas\n\n  rascunho\n- item cru  ")).toBe(true);
    expect(buildNoteMarkdown("Roda", note, false)).not.toContain("Minhas notas");
    expect(buildNoteMarkdown("Roda", { generated, myNotes: "   " }, true)).not.toContain("Minhas notas");
  });

  it("sem nota gerada devolve só o título, com fallback para Sem título", () => {
    expect(buildNoteMarkdown("", { generated: null, myNotes: "" }, true)).toBe("# Sem título");
    expect(buildNoteMarkdown("Rápida", { generated: null, myNotes: "oi" }, true)).toBe("# Rápida\n\n## Minhas notas\n\noi");
    expect(buildNoteMarkdown("Sem resumo", { generated: { ...generated, summary: "", sections: [] }, myNotes: "" }, false)).toBe("# Sem resumo");
  });
});
