import { describe, expect, it } from "vitest";
import { echoWords, findEchoedMicLines, isEchoOfCall, speakerRepeatedFromCall, type SpokenLine, type TimedLine } from "@/lib/echo";

const T0 = 1_760_000_000_000;
const call = (seconds: number, text: string, key = `tab-${seconds}`): TimedLine => ({ key, at: T0 + seconds * 1000, text });
const mic = (seconds: number, text: string, key = `mic-${seconds}`): TimedLine => ({ key, at: T0 + seconds * 1000, text });

describe("eco da caixa de som no microfone", () => {
  it("normaliza acento, pontuação e caixa", () => {
    expect(echoWords("Ação, já!  Três-quatro?")).toEqual(["acao", "ja", "tres", "quatro"]);
  });

  it("some a fala do microfone que repete a chamada no mesmo instante", () => {
    const calls = [call(10, "O girassol da varanda cresceu dois palmos nesta semana inteira")];
    expect(isEchoOfCall(mic(10.2, "o girassol da varanda cresceu dois palmos nesta semana inteira"), calls)).toBe(true);
  });

  it("some o eco mesmo com a transcrição um pouco diferente", () => {
    const calls = [call(30, "Amanhã a gente leva o bolo de fubá pra feira do bairro, tá bom?")];
    expect(isEchoOfCall(mic(30.4, "amanhã a gente leva o bolo de fuba para feira do bairro tá bom"), calls)).toBe(true);
  });

  it("some o eco que pega o fim de uma fala da chamada e o começo da seguinte", () => {
    const calls = [
      call(50, "a lancha amarela saiu cedo do porto"),
      call(53, "e voltou cheia de peixe no fim da tarde"),
    ];
    expect(isEchoOfCall(mic(51, "saiu cedo do porto e voltou cheia de peixe"), calls)).toBe(true);
  });

  it("some o eco que o microfone começou a captar um pouco antes da chamada", () => {
    const calls = [call(70, "o trem azul passa na estação às sete e meia")];
    expect(isEchoOfCall(mic(68.5, "o trem azul passa na estação às sete e meia"), calls)).toBe(true);
  });

  it("fica a repetição de verdade: a dona repete a frase depois que a outra pessoa terminou", () => {
    const calls = [call(90, "a entrega das cadeiras ficou para quinta de manhã")];
    expect(isEchoOfCall(mic(94, "a entrega das cadeiras ficou para quinta de manhã"), calls)).toBe(false);
  });

  it("fica a repetição curta logo em seguida, como uma confirmação", () => {
    const calls = [call(110, "o pedido sai na terça")];
    expect(isEchoOfCall(mic(112, "o pedido sai na terça"), calls)).toBe(false);
  });

  it("fica a fala curta igual, porque com menos de quatro palavras não dá pra saber", () => {
    const calls = [call(130, "tudo certo então")];
    expect(isEchoOfCall(mic(130.1, "tudo certo então"), calls)).toBe(false);
  });

  it("fica a fala da dona misturada com o eco, porque ela tem conteúdo próprio", () => {
    const calls = [call(150, "a padaria fecha às seis no sábado")];
    expect(isEchoOfCall(mic(150, "a padaria fecha às seis no sábado mas eu acho que dá tempo de passar no mercado e na farmácia antes"), calls)).toBe(false);
  });

  it("fica a fala diferente no mesmo instante, mesmo com palavras comuns em volta", () => {
    const calls = [call(170, "eu acho que a gente precisa ver isso com calma depois que o time voltar do almoço")];
    expect(isEchoOfCall(mic(170, "eu concordo com a ideia do quadro novo"), calls)).toBe(false);
  });

  it("não junta palavras soltas espalhadas pela chamada para formar um eco", () => {
    const calls = [call(190, "eu fui na praia e depois a gente comeu peixe com o pessoal que veio de longe para isso")];
    expect(isEchoOfCall(mic(190, "eu a gente o pessoal isso"), calls)).toBe(false);
  });

  it("fica a fala da dona quando a chamada mais próxima é de muito antes", () => {
    const calls = [call(200, "a chave do depósito está na gaveta da recepção")];
    expect(isEchoOfCall(mic(240, "a chave do depósito está na gaveta da recepção"), calls)).toBe(false);
  });

  it("devolve só as chaves das falas de eco", () => {
    const calls = [call(300, "o caminhão chega depois do almoço com as caixas")];
    const lines = [mic(300.1, "o caminhão chega depois do almoço com as caixas", "eco"), mic(305, "o caminhão chega depois do almoço com as caixas", "repete")];
    expect(findEchoedMicLines(lines, calls)).toEqual(["eco"]);
  });
});

describe("speakerRepeatedFromCall", () => {
  const said = (seconds: number, speaker: string, text: string): SpokenLine => ({ key: `${speaker}-${seconds}`, at: T0 + seconds * 1000, text, speaker });
  const heard = (seconds: number, text: string): TimedLine => ({ key: `mic-${seconds}`, at: T0 + seconds * 1000, text });
  const calls = [said(10, "Pessoa 1", "a planilha das turmas da tarde fica pronta na quinta"), said(17, "Pessoa 2", "e o relatório da feira sai na segunda")];

  it("names the call voice that a microphone line repeats a few seconds later", () => {
    expect(speakerRepeatedFromCall(heard(16, "a planilha das turmas da tarde fica pronta na quinta"), calls)).toBe("Pessoa 1");
  });

  it("still names it when the microphone transcribed the sentence a little differently", () => {
    expect(speakerRepeatedFromCall(heard(16, "a planilha das turma da tarde fica pronta quinta"), calls)).toBe("Pessoa 1");
  });

  it("ignores short replies", () => {
    expect(speakerRepeatedFromCall(heard(12, "sim, na quinta"), calls)).toBeNull();
  });

  it("ignores a line that only shares a few words with the call", () => {
    expect(speakerRepeatedFromCall(heard(14, "a planilha eu ainda não abri hoje cedo"), calls)).toBeNull();
  });

  it("ignores a call line older than the lookback window", () => {
    expect(speakerRepeatedFromCall(heard(30, "a planilha das turmas da tarde fica pronta na quinta"), calls)).toBeNull();
  });
});
