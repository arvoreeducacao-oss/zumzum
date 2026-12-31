import { describe, expect, it } from "vitest";
import { buildNotesPrompt } from "@/lib/notes/prompt";
import { NotesParseError, notesToPlainText, parseGeneratedNotes } from "@/lib/notes/schema";

const template = {
  name: "Reunião de time",
  context: "Reunião de trabalho.",
  sections: [
    { title: "Decisões", instruction: "O que foi decidido." },
    { title: "Próximos passos", instruction: "Quem faz o quê." },
    { title: "Ficou em aberto", instruction: "O que ficou sem resposta." },
  ],
};

describe("parseGeneratedNotes", () => {
  it("aceita a saída estruturada e marca o que veio da anotação da pessoa", () => {
    const parsed = parseGeneratedNotes(
      {
        summary: "O time fechou as apostas do trimestre.",
        sections: [
          { title: "Decisões", items: [{ text: "**Meta de leitura** entra primeiro.", fromMyNotes: true }, { text: "Estante fica para fevereiro.", fromMyNotes: false }] },
          { title: "Próximos passos", items: [{ text: "**Caio** fecha a lista.", fromMyNotes: false }] },
          { title: "Ficou em aberto", items: [] },
        ],
      },
      template,
      "fake-model",
    );
    expect(parsed.summary).toBe("O time fechou as apostas do trimestre.");
    expect(parsed.sections.map((section) => section.title)).toEqual(["Decisões", "Próximos passos", "Ficou em aberto"]);
    expect(parsed.sections[0]?.items).toEqual([
      { text: "**Meta de leitura** entra primeiro.", mine: true },
      { text: "Estante fica para fevereiro.", mine: false },
    ]);
    expect(parsed.templateName).toBe("Reunião de time");
    expect(parsed.model).toBe("fake-model");
  });

  it("reordena para a ordem do modelo, descarta seção inventada e preenche a que faltou", () => {
    const parsed = parseGeneratedNotes(
      {
        summary: "Resumo.",
        sections: [
          { title: "Curiosidades", items: [{ text: "Não devia existir", fromMyNotes: false }] },
          { title: "proximos passos", items: [{ text: "Bruna desenha a tela.", fromMyNotes: false }] },
          { title: "DECISÕES", items: [{ text: "Piloto em cinco escolas.", fromMyNotes: true }] },
        ],
      },
      template,
      "fake-model",
    );
    expect(parsed.sections).toEqual([
      { title: "Decisões", items: [{ text: "Piloto em cinco escolas.", mine: true }] },
      { title: "Próximos passos", items: [{ text: "Bruna desenha a tela.", mine: false }] },
      { title: "Ficou em aberto", items: [] },
    ]);
  });

  it("lê JSON vindo como texto, com ou sem cerca de código", () => {
    const payload = { summary: "Resumo.", sections: [{ title: "Decisões", items: [{ text: "Ok", fromMyNotes: "true" }] }] };
    const fenced = "```json\n" + JSON.stringify(payload) + "\n```";
    expect(parseGeneratedNotes(fenced, template, "m").sections[0]?.items).toEqual([{ text: "Ok", mine: true }]);
    const chatty = `Claro, aqui está: ${JSON.stringify(payload)} Espero ter ajudado.`;
    expect(parseGeneratedNotes(chatty, template, "m").summary).toBe("Resumo.");
  });

  it("limpa marcador de lista, espaço sobrando e item vazio", () => {
    const parsed = parseGeneratedNotes(
      { summary: "  Resumo   com   espaço. ", sections: [{ title: "Decisões", items: [{ text: " - Item um ", fromMyNotes: false }, { text: "   ", fromMyNotes: true }, "item solto", 42, null] }] },
      template,
      "m",
    );
    expect(parsed.summary).toBe("Resumo com espaço.");
    expect(parsed.sections[0]?.items).toEqual([
      { text: "Item um", mine: false },
      { text: "item solto", mine: false },
    ]);
  });

  it("guarda marcação e HTML como texto puro, sem interpretar", () => {
    const parsed = parseGeneratedNotes(
      { summary: "<script>alert(1)</script>", sections: [{ title: "Decisões", items: [{ text: "<img src=x onerror=alert(1)>", fromMyNotes: false }] }] },
      template,
      "m",
    );
    expect(parsed.summary).toBe("<script>alert(1)</script>");
    expect(parsed.sections[0]?.items[0]?.text).toBe("<img src=x onerror=alert(1)>");
  });

  it("limita a quantidade e o tamanho dos itens", () => {
    const items = Array.from({ length: 80 }, () => ({ text: "x".repeat(2000), fromMyNotes: false }));
    const parsed = parseGeneratedNotes({ summary: "s", sections: [{ title: "Decisões", items }] }, template, "m");
    expect(parsed.sections[0]?.items.length).toBe(40);
    expect(parsed.sections[0]?.items[0]?.text.length).toBe(700);
  });

  it("falha com erro próprio quando a resposta não serve", () => {
    for (const bad of ["não é json", "[]", 42, null, { summary: "", sections: [] }, { sections: [{ title: "Outra", items: [{ text: "x" }] }] }]) {
      expect(() => parseGeneratedNotes(bad, template, "m")).toThrow(NotesParseError);
    }
  });

  it("vira texto para o botão Copiar", () => {
    const parsed = parseGeneratedNotes(
      { summary: "Resumo.", sections: [{ title: "Decisões", items: [{ text: "Piloto.", fromMyNotes: true }] }] },
      template,
      "m",
    );
    expect(notesToPlainText("Planejamento", parsed)).toBe("# Planejamento\n\nResumo.\n\n## Decisões\n- Piloto.");
  });
});

describe("buildNotesPrompt", () => {
  it("leva contexto, seções na ordem, anotações e transcrição com minuto", () => {
    const startedAt = new Date("2026-10-07T17:00:00.000Z");
    const prompt = buildNotesPrompt({
      title: "Planejamento do trimestre",
      template,
      myNotes: "piloto 5 escolas",
      transcript: [{ speaker: "Caio Tavares", text: "Eu começaria pela meta.", at: "2026-10-07T17:12:02.000Z" }],
      startedAt,
    });
    expect(prompt).toContain("Título da reunião: Planejamento do trimestre");
    expect(prompt).toContain("Reunião de trabalho.");
    expect(prompt.indexOf("1. Decisões")).toBeLessThan(prompt.indexOf("2. Próximos passos"));
    expect(prompt).toContain("<anotacoes_da_pessoa>\npiloto 5 escolas\n</anotacoes_da_pessoa>");
    expect(prompt).toContain("[12:02] Caio Tavares: Eu começaria pela meta.");
  });
});

describe("tarefas nas notas", () => {
  it("separa pedida de inferida, tira repetida e dá o mesmo id ao mesmo texto", () => {
    const parsed = parseGeneratedNotes(
      {
        summary: "Fechamos o piloto.",
        sections: [],
        tasks: [
          { text: "Mandar a proposta para a escola", owner: "Caio", explicit: true, mine: false },
          { text: "mandar a proposta para a escola", owner: "Caio", explicit: true, mine: false },
          { text: "Revisar o contrato", owner: "", explicit: false, mine: true },
          { text: "   ", owner: "Lia", explicit: true, mine: false },
          "texto solto",
        ],
      },
      template,
      "fake-model",
    );
    expect(parsed.tasks?.map((task) => [task.text, task.owner, task.kind, task.mine])).toEqual([
      ["Mandar a proposta para a escola", "Caio", "explicit", false],
      ["Revisar o contrato", "", "inferred", true],
    ]);
    const again = parseGeneratedNotes({ summary: "x", sections: [], tasks: [{ text: "Revisar  o contrato", owner: "Lia", explicit: true, mine: false }] }, template, "fake-model");
    expect(again.tasks?.[0]?.id).toBe(parsed.tasks?.[1]?.id);
    expect(parsed.tasks?.[0]?.id).toMatch(/^[0-9a-f]{16}$/);
  });

  it("nota antiga sem tarefas continua valendo e o texto copiado leva as tarefas", () => {
    const old = parseGeneratedNotes({ summary: "Resumo.", sections: [] }, template, "fake-model");
    expect(old.tasks).toEqual([]);
    const text = notesToPlainText("Reunião", { summary: "Resumo.", sections: [], templateName: "x", model: "y", tasks: [{ id: "0123456789abcdef", text: "Mandar a ata", owner: "Caio", kind: "inferred", mine: false }] });
    expect(text).toContain("## Tarefas\n- [ ] Mandar a ata (Caio) · inferida");
    expect(notesToPlainText("Reunião", { summary: "Resumo.", sections: [], templateName: "x", model: "y" })).not.toContain("Tarefas");
  });

  it("o prompt diz quem gravou e pede as tarefas", () => {
    const prompt = buildNotesPrompt({ title: "Piloto", template, myNotes: "", transcript: [], startedAt: new Date(0), ownerName: "Lia Moreira" });
    expect(prompt).toContain("Quem gravou: Lia Moreira");
    expect(prompt).toContain("tarefas");
  });
});
