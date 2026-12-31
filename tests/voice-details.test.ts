import { describe, expect, it } from "vitest";
import { describeVoice, repeatedLines, voiceHintOf, type TranscriptRow } from "@/lib/voice-details";

const T0 = Date.UTC(2026, 10, 20, 14, 0, 0);
const row = (seconds: number, source: string, speaker: string, text: string): TranscriptRow => ({ key: `${source}-${seconds}`, speaker, source, at: new Date(T0 + seconds * 1000), text });
const at = (seconds: number) => new Date(T0 + seconds * 1000).toISOString();

const PLANILHA = "a planilha das turmas da tarde fica pronta na quinta";
const CADEIRAS = "eu levo as cadeiras da biblioteca para o pátio";
const LISTA = "a lista fica comigo, eu imprimo amanhã cedo";
const PRESENCA = "e quem cuida da lista de presença?";

const rows = [
  row(0, "mic", "Lia Moreira", "bom dia, vamos começar pela agenda da feira"),
  row(5, "tab", "Pessoa 1", PLANILHA),
  row(9, "mic", "Pessoa 2", PLANILHA),
  row(20, "mic", "Pessoa 2", CADEIRAS),
  row(40, "mic", "Pessoa 2", "ok"),
  row(60, "tab", "Pessoa 1", PRESENCA),
  row(65, "mic", "Pessoa 2", LISTA),
  row(80, "mic", "Pessoa 2", "beleza"),
];

describe("voice details", () => {
  it("finds the microphone lines that repeat what a call voice said", () => {
    expect(repeatedLines("Pessoa 2", rows)).toEqual(new Map([["mic-9", "Pessoa 1"]]));
    expect(repeatedLines("Pessoa 2", rows.filter((line) => line.source !== "tab")).size).toBe(0);
  });

  it("describes a microphone voice with its longest own lines, what came before and the repeats", () => {
    expect(describeVoice("Pessoa 2", rows)).toEqual({
      speaker: "Pessoa 2",
      source: "mic",
      lineCount: 5,
      firstAt: at(9),
      lastAt: at(80),
      firstKey: "mic-9",
      excerpts: [
        { key: "mic-20", at: at(20), text: CADEIRAS, before: { speaker: "Pessoa 1", text: PLANILHA } },
        { key: "mic-65", at: at(65), text: LISTA, before: { speaker: "Pessoa 1", text: PRESENCA } },
        { key: "mic-80", at: at(80), text: "beleza", before: { speaker: "Pessoa 1", text: PRESENCA } },
      ],
      repeats: { count: 1, speaker: "Pessoa 1" },
    });
  });

  it("never reports repeats for a call voice", () => {
    const call = describeVoice("Pessoa 1", rows);
    expect(call.source).toBe("call");
    expect(call.repeats).toBeNull();
    expect(call.excerpts.map((excerpt) => excerpt.key)).toEqual(["tab-5", "tab-60"]);
    expect(call.excerpts[0]?.before).toEqual({ speaker: "Lia Moreira", text: "bom dia, vamos começar pela agenda da feira" });
  });

  it("leaves out what was said more than a minute before", () => {
    const quiet = [row(0, "tab", "Pessoa 1", PRESENCA), row(90, "mic", "Pessoa 2", LISTA)];
    expect(describeVoice("Pessoa 2", quiet).excerpts[0]?.before).toBeNull();
  });

  it("gives the row hint the origin and the longest line that is not a repeat", () => {
    expect(voiceHintOf("Pessoa 2", rows)).toEqual({ source: "mic", sample: CADEIRAS });
    expect(voiceHintOf("Pessoa 1", rows)).toEqual({ source: "call", sample: PLANILHA });
    expect(voiceHintOf("Pessoa 9", rows)).toBeNull();
  });

  it("cuts a long line of the voice between two words", () => {
    const long = "a gente pode levar as turmas da tarde para a biblioteca na quinta, depois do intervalo, e cada professora escolhe três livros para ler em voz alta, enquanto a coordenação organiza as mesas do pátio e a lista de presença das famílias que vêm para a feira";
    const text = describeVoice("Pessoa 2", [row(0, "mic", "Pessoa 2", long)]).excerpts[0]?.text ?? "";
    expect(text.length).toBeLessThanOrEqual(240);
    expect(text.endsWith("…")).toBe(true);
    const kept = text.slice(0, -1);
    expect(long.startsWith(kept)).toBe(true);
    expect(long.charAt(kept.length)).toBe(" ");
  });

  it("keeps the end of a long line said before, from the start of a sentence", () => {
    const before = "o tipo consultivo, a IA é muito consultiva e a gente tava falando do grupo do WhatsApp lá, né, mas eu sinto que ele acha que é muito consultivo. E aí pra mim o próximo passo é mostrar os números da turma para a diretora";
    const excerpt = describeVoice("Pessoa 2", [row(0, "tab", "Pessoa 1", before), row(5, "mic", "Pessoa 2", CADEIRAS)]).excerpts[0];
    expect(excerpt?.before).toEqual({ speaker: "Pessoa 1", text: "…E aí pra mim o próximo passo é mostrar os números da turma para a diretora" });
  });

  it("clips long lines and collapses their spaces", () => {
    const long = `${"a feira começa cedo   e termina tarde ".repeat(8)}fim`;
    const sample = voiceHintOf("Pessoa 3", [row(0, "caption", "Pessoa 3", long)])?.sample ?? "";
    expect(sample.length).toBeLessThanOrEqual(160);
    expect(sample.length).toBeGreaterThan(150);
    expect(sample.endsWith("…")).toBe(true);
    expect(sample).not.toContain("  ");
  });
});
