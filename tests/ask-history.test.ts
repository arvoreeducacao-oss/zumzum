import { describe, expect, it } from "vitest";
import { ASK_HISTORY_LIMITS, buildAskMessages, readAskHistory } from "@/lib/ask";
import { recentAskHistory } from "@/lib/ask-history";

describe("conversa sobre a reunião", () => {
  it("sem conversa anterior, manda o material e a pergunta numa mensagem só", () => {
    expect(buildAskMessages("<notas>x</notas>", "O que decidimos?", [])).toEqual([
      { role: "user", content: "<notas>x</notas>\n\nPergunta: O que decidimos?" },
    ]);
  });

  it("com conversa anterior, o material vai uma vez e as perguntas seguem em ordem", () => {
    const messages = buildAskMessages("<notas>x</notas>", "E quem fecha?", [
      { question: "O que decidimos?", answer: "Adiar a migração." },
      { question: "Para quando?", answer: "Primeiro trimestre." },
    ]);
    expect(messages).toEqual([
      { role: "user", content: "<notas>x</notas>\n\nPergunta: O que decidimos?" },
      { role: "assistant", content: "Adiar a migração." },
      { role: "user", content: "Pergunta: Para quando?" },
      { role: "assistant", content: "Primeiro trimestre." },
      { role: "user", content: "Pergunta: E quem fecha?" },
    ]);
  });

  it("descarta o que não é pergunta e resposta e guarda só as últimas", () => {
    expect(readAskHistory("nada", 2000)).toEqual([]);
    expect(readAskHistory([null, { question: "a" }, { question: " ", answer: "b" }, { question: "c", answer: "d" }], 2000)).toEqual([{ question: "c", answer: "d" }]);
    const many = Array.from({ length: ASK_HISTORY_LIMITS.turns + 3 }, (_, index) => ({ question: `q${index}`, answer: `a${index}` }));
    const kept = readAskHistory(many, 2000);
    expect(kept).toHaveLength(ASK_HISTORY_LIMITS.turns);
    expect(kept[0]?.question).toBe("q3");
  });

  it("corta pergunta e resposta compridas demais", () => {
    const [turn] = readAskHistory([{ question: "x".repeat(50), answer: "y".repeat(ASK_HISTORY_LIMITS.answerChars + 10) }], 10);
    expect(turn?.question).toHaveLength(10);
    expect(turn?.answer).toHaveLength(ASK_HISTORY_LIMITS.answerChars);
  });

  it("keeps the request small: the site sends only the last turns, with long answers cut", () => {
    const many = Array.from({ length: ASK_HISTORY_LIMITS.turns + 5 }, (_, index) => ({ question: `q${index}`, answer: "a".repeat(ASK_HISTORY_LIMITS.answerChars + 50) }));
    const sent = recentAskHistory(many);
    expect(sent).toHaveLength(ASK_HISTORY_LIMITS.turns);
    expect(sent[0]?.question).toBe("q5");
    expect(sent.every((turn) => turn.answer.length === ASK_HISTORY_LIMITS.answerChars)).toBe(true);
    expect(new TextEncoder().encode(JSON.stringify({ question: "x".repeat(2000), history: sent })).byteLength).toBeLessThan(256 * 1024);
  });
});
