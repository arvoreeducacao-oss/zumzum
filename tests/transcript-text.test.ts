import { describe, expect, it } from "vitest";
import { transcriptToPlainText } from "@/lib/format";
import { formatTranscriptForModel } from "@/lib/notes/prompt";

describe("transcriptToPlainText", () => {
  it("vira texto para o botão Copiar, com quem falou e a hora", () => {
    const text = transcriptToPlainText("Planejamento", [
      { speaker: "Caio Tavares", at: "2026-10-07T17:12:02.000Z", text: "Eu começaria pela meta." },
      { speaker: "", at: "2026-10-07T17:13:40.000Z", text: "Concordo." },
    ]);
    expect(text).toBe("# Planejamento\n\nCaio Tavares (14:12)\nEu começaria pela meta.\n\nPessoa não identificada (14:13)\nConcordo.");
  });

  it("sem título e sem falas devolve só o cabeçalho", () => {
    expect(transcriptToPlainText("", [])).toBe("# Sem título");
  });
});

describe("mensagem do chat do Meet", () => {
  const lines = [
    { speaker: "Caio Tavares", at: "2026-10-07T17:12:02.000Z", text: "Eu começaria pela meta.", source: "tab" },
    { speaker: "Aninha Souza", at: "2026-10-07T17:12:30.000Z", text: "Acho que dá para fazer de outro jeito.", source: "chat" },
  ];

  it("leva o autor com a marca no chat no botão Copiar", () => {
    expect(transcriptToPlainText("Planejamento", lines)).toContain("Aninha Souza no chat (14:12)\nAcho que dá para fazer de outro jeito.");
  });

  it("entra na transcrição que vai para a nota no horário dela", () => {
    expect(formatTranscriptForModel(lines, new Date("2026-10-07T17:12:00.000Z"))).toBe(
      "[00:02] Caio Tavares: Eu começaria pela meta.\n[00:30] Aninha Souza no chat: Acho que dá para fazer de outro jeito.",
    );
  });
});
