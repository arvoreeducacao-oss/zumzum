import { describe, expect, it } from "vitest";
import { foldCaptionBatch, mergeCaptionText, parseCaptionBatch } from "@/lib/captions";

describe("mergeCaptionText", () => {
  it("fala que cresce fica com o texto maior", () => {
    expect(mergeCaptionText("Eu começaria", "Eu começaria pela meta por turma")).toBe("Eu começaria pela meta por turma");
  });

  it("reenvio de versão antiga não encolhe a fala", () => {
    expect(mergeCaptionText("Eu começaria pela meta por turma", "Eu começaria pela meta")).toBe(
      "Eu começaria pela meta por turma",
    );
  });

  it("mesmo texto não muda nada", () => {
    expect(mergeCaptionText("Fechado.", "Fechado.")).toBe("Fechado.");
  });

  it("ignora diferença de pontuação e maiúscula ao comparar prefixo", () => {
    expect(mergeCaptionText("eu começaria pela meta", "Eu começaria pela meta, por turma.")).toBe(
      "Eu começaria pela meta, por turma.",
    );
  });

  it("junta quando a janela da legenda rolou e só sobrou o fim", () => {
    expect(
      mergeCaptionText("Eu começaria pela meta por turma, é o que as escolas", "as escolas mais pedem desde agosto"),
    ).toBe("Eu começaria pela meta por turma, é o que as escolas mais pedem desde agosto");
  });

  it("trecho que já está no meio da fala não duplica", () => {
    expect(mergeCaptionText("piloto em cinco escolas começando dia vinte", "cinco escolas começando")).toBe(
      "piloto em cinco escolas começando dia vinte",
    );
  });

  it("correção do Meet no meio da fala fica com a versão mais completa", () => {
    expect(mergeCaptionText("Eu começaria pela neta", "Eu começaria pela meta por turma")).toBe(
      "Eu começaria pela meta por turma",
    );
  });

  it("texto sem relação é acrescentado, nunca descartado", () => {
    expect(mergeCaptionText("Concordo com isso", "Agora outro assunto diferente")).toBe(
      "Concordo com isso Agora outro assunto diferente",
    );
  });

  it("texto vazio de qualquer lado preserva o outro", () => {
    expect(mergeCaptionText("", "Oi")).toBe("Oi");
    expect(mergeCaptionText("Oi", "  ")).toBe("Oi");
  });

  it("aplicar o mesmo lote duas vezes dá o mesmo resultado", () => {
    const once = mergeCaptionText("Eu começaria", "Eu começaria pela meta");
    expect(mergeCaptionText(once, "Eu começaria pela meta")).toBe(once);
    const joined = mergeCaptionText("a b c d", "c d e f");
    expect(mergeCaptionText(joined, "c d e f")).toBe(joined);
  });
});

describe("parseCaptionBatch", () => {
  const now = Date.UTC(2026, 9, 7, 17, 0, 0);

  it("lê o corpo do contrato da extensão", () => {
    const batch = parseCaptionBatch(
      {
        captions: true,
        inCall: true,
        lines: [{ key: "k1", speaker: "Caio Tavares", text: "Oi", seenAt: now - 1000 }],
        sentAt: now,
        command: "start",
        title: "Planejamento",
        tab: 12,
        id: "pla-nejt-tri",
      },
      now,
    );
    expect(batch).toEqual({
      captions: true,
      inCall: true,
      lines: [{ key: "k1", speaker: "Caio Tavares", text: "Oi", seenAt: now - 1000 }],
      command: "start",
      receivingAudio: false,
      title: "Planejamento",
      tabKey: "tab:12",
    });
  });

  it("descarta linha sem chave ou sem texto e comando desconhecido", () => {
    const batch = parseCaptionBatch(
      { lines: [{ key: "", text: "a" }, { key: "k", text: " " }, "lixo", null, { key: "ok", text: "vale" }], command: "apagar", id: "sala" },
      now,
    );
    expect(batch.lines.map((line) => line.key)).toEqual(["ok"]);
    expect(batch.command).toBe("");
  });

  it("funde a mesma chave repetida dentro do lote", () => {
    const folded = foldCaptionBatch([
      { key: "k", speaker: "Caio", text: "Eu começaria", seenAt: 200 },
      { key: "k", speaker: "", text: "Eu começaria pela meta", seenAt: 100 },
    ]);
    expect(folded).toEqual([{ key: "k", speaker: "Caio", text: "Eu começaria pela meta", seenAt: 100 }]);
  });

  it("aceita seenAt em ISO ou em segundos e nunca aceita futuro distante", () => {
    const batch = parseCaptionBatch(
      {
        id: "sala",
        lines: [
          { key: "a", text: "x", seenAt: "2026-10-07T16:59:00.000Z" },
          { key: "b", text: "x", seenAt: Math.floor(now / 1000) },
          { key: "c", text: "x", seenAt: now + 999_999_999 },
        ],
      },
      now,
    );
    expect(batch.lines[0]?.seenAt).toBe(Date.UTC(2026, 9, 7, 16, 59, 0));
    expect(batch.lines[1]?.seenAt).toBe(Math.floor(now / 1000) * 1000);
    expect(batch.lines[2]?.seenAt).toBe(now + 60_000);
  });

  it("a aba identifica a gravação, o id do corpo é só um contador e a falta de aba não derruba o lote", () => {
    expect(parseCaptionBatch({ id: 7, tab: 12, lines: [] }, now).tabKey).toBe("tab:12");
    expect(parseCaptionBatch({ id: 8, tab: 12, lines: [] }, now).tabKey).toBe("tab:12");
    expect(parseCaptionBatch({ id: 7, tab: 13, lines: [] }, now).tabKey).toBe("tab:13");
    expect(parseCaptionBatch({ lines: [] }, now).tabKey).toBe("tab:sem-aba");
  });

  it("corta texto e quantidade de linhas no limite", () => {
    const lines = Array.from({ length: 5200 }, (_, index) => ({ key: `k${index}`, text: "a".repeat(9000), seenAt: now }));
    const batch = parseCaptionBatch({ id: "sala", lines }, now);
    expect(batch.lines.length).toBe(5000);
    expect(batch.lines[0]?.text.length).toBe(6000);
  });
});
