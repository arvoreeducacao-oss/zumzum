import { describe, expect, it } from "vitest";
import { isSelfCaption, matchCaptionNames, type TimedLine } from "@/lib/notes/caption-names";

const START = Date.UTC(2026, 9, 28, 15, 0, 0);
const at = (seconds: number) => START + seconds * 1000;
const line = (key: string, speaker: string, seconds: number, text: string): TimedLine => ({ key, speaker, at: at(seconds), text });

const CAPTIONS = [
  line("c1", "Falcone", 0.8, "Ontem eu encontrei um baralho antigo na minha gaveta"),
  line("c2", "Falcone", 6, "então acho que eu levaria um baralho pra passar o tempo"),
  line("c3", "Nadia Kessler", 14.5, "Boa eu também gostei do baralho eu levaria uma lanterna de cabeça"),
  line("c4", "Você", 22, "Concordo com vocês"),
  line("c5", "Nadia Kessler", 26.4, "ia ficar bem perdida sem enxergar o caminho"),
  line("c6", "Falcone", 34.6, "vamos escolher os temas da oficina agora"),
];

describe("nomes da legenda do Meet nas vozes separadas", () => {
  it("dá a cada Pessoa N o nome que a legenda mostrou no mesmo horário", () => {
    const targets = [
      line("t1", "Pessoa 1", 0, "Ontem, eu encontrei um baralho antigo na minha gaveta"),
      line("t2", "Pessoa 1", 5, "Então acho que eu levaria um baralho pra passar o tempo"),
      line("t3", "Pessoa 2", 14, "Boa, eu também. Gostei do baralho. Eu levaria uma lanterna de cabeça"),
      line("t4", "Pessoa 2", 26, "Ia ficar bem perdida sem enxergar o caminho"),
      line("t5", "Pessoa 3", 34, "Vamos escolher os temas da oficina agora"),
    ];
    const naming = matchCaptionNames(targets, CAPTIONS);
    expect([...naming.byLabel].sort()).toEqual([
      ["Pessoa 1", "Falcone"],
      ["Pessoa 2", "Nadia Kessler"],
      ["Pessoa 3", "Falcone"],
    ]);
    expect(naming.byKey.size).toBe(0);
  });

  it("nomeia fala por fala o som da chamada que não foi separado, só quando as palavras batem", () => {
    const targets = [
      line("t1", "Chamada", 1, "Ontem eu encontrei um baralho antigo na minha gaveta"),
      line("t2", "Chamada", 14, "Boa eu também gostei do baralho eu levaria uma lanterna de cabeça"),
      line("t3", "Chamada", 40, "Alguém mais quer falar"),
      line("t4", "Som da aba", 26.5, "ia ficar bem perdida sem enxergar o caminho"),
    ];
    const naming = matchCaptionNames(targets, CAPTIONS);
    expect([...naming.byKey].sort()).toEqual([
      ["t1", "Falcone"],
      ["t2", "Nadia Kessler"],
      ["t4", "Nadia Kessler"],
    ]);
  });

  it("não usa a própria legenda de quem grava nem nomeia quem já tem nome", () => {
    const targets = [line("t1", "Pessoa 1", 22, "Concordo com vocês"), line("t2", "Ana", 0, "Ontem eu encontrei um baralho antigo")];
    const naming = matchCaptionNames(targets, CAPTIONS);
    expect(naming.byLabel.size).toBe(0);
    expect(naming.byKey.size).toBe(0);
    expect(isSelfCaption("Você")).toBe(true);
    expect(isSelfCaption(" You ")).toBe(true);
    expect(isSelfCaption("Hugo")).toBe(false);
  });

  it("deixa sem nome o rótulo dividido entre duas pessoas e o que mal aparece", () => {
    const targets = [
      line("t1", "Pessoa 1", 1, "Ontem eu encontrei um baralho antigo na minha gaveta"),
      line("t2", "Pessoa 1", 14.5, "Boa eu também gostei do baralho eu levaria uma lanterna de cabeça"),
      line("t3", "Pessoa 2", 300, "fala que ninguém legendou"),
    ];
    const naming = matchCaptionNames(targets, CAPTIONS);
    expect(naming.byLabel.size).toBe(0);
  });

  it("sem legenda nada muda", () => {
    expect(matchCaptionNames([line("t1", "Pessoa 1", 0, "oi")], []).byLabel.size).toBe(0);
  });

  it("usa a linha do tempo de quem falou no Meet, sem legenda nenhuma", () => {
    const turn = (key: string, speaker: string, from: number, to: number): TimedLine => ({ key, speaker, text: "", at: at(from), until: at(to) });
    const turns = [turn("u1", "Falcone", 0.4, 9.6), turn("u2", "Nadia Kessler", 10.4, 21), turn("u3", "Falcone", 30.4, 36)];
    const separated = matchCaptionNames(
      [line("t1", "Pessoa 1", 0, "uma fala longa do falcone sobre o baralho"), line("t2", "Pessoa 2", 10, "a nadia fala da lanterna"), line("t3", "Pessoa 1", 30, "vamos escolher")],
      turns,
    );
    expect([...separated.byLabel].sort()).toEqual([
      ["Pessoa 1", "Falcone"],
      ["Pessoa 2", "Nadia Kessler"],
    ]);
    const mixed = matchCaptionNames(
      [line("m1", "Chamada", 1, "uma fala longa do falcone"), line("m2", "Chamada", 9, "metade de um metade de outro"), line("m3", "Chamada", 50, "ninguém falava")],
      turns,
    );
    expect([...mixed.byKey]).toEqual([["m1", "Falcone"]]);
  });
});
