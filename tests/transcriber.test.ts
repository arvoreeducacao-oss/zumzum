import { describe, expect, it } from "vitest";
import { DEFAULT_TRANSCRIBE_MODEL } from "@/lib/config";
import {
  cleanTranscription,
  configuredTranscriber,
  gatewayChatTranscriber,
  looksInventedOverSilence,
  looksLikeRefusal,
  NO_SPEECH_SENTINEL,
  outputTokenLimit,
  SILENT_BYTES_PER_SECOND,
  sizeLooksSilent,
  type FetchLike,
} from "@/lib/transcriber";

type SentBody = {
  model: string;
  temperature: number;
  max_tokens: number;
  messages: { role: string; content: { type: string; text?: string; file?: { data: string; media_type: string; filename: string } }[] }[];
};

function replying(content: unknown, finishReason: string = "stop"): { fetchImpl: FetchLike; calls: { url: string; init: RequestInit }[] } {
  const calls: { url: string; init: RequestInit }[] = [];
  return {
    calls,
    fetchImpl: async (url, init) => {
      calls.push({ url, init });
      return new Response(JSON.stringify({ choices: [{ finish_reason: finishReason, message: { role: "assistant", content } }] }), { status: 200 });
    },
  };
}

describe("transcritor pelo chat do gateway", () => {
  it("manda o áudio em base64 como arquivo para /chat/completions, com temperatura zero e a chave no header", async () => {
    const { fetchImpl, calls } = replying("  olá, tudo bem  ");
    const transcriber = gatewayChatTranscriber({ apiKey: "chave-de-teste", model: "modelo-de-teste", baseUrl: "https://gateway.exemplo/v1/", fetchImpl });
    const text = await transcriber.transcribe({ audio: new Uint8Array([1, 2, 3]), mime: "audio/webm;codecs=opus", language: "pt" });
    expect(text).toBe("olá, tudo bem");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.url).toBe("https://gateway.exemplo/v1/chat/completions");
    expect(calls[0]?.init.method).toBe("POST");
    const headers = calls[0]?.init.headers as Record<string, string>;
    expect(headers.authorization).toBe("Bearer chave-de-teste");
    expect(headers["content-type"]).toBe("application/json");
    expect(calls[0]?.init.signal).toBeInstanceOf(AbortSignal);
    const body = JSON.parse(calls[0]?.init.body as string) as SentBody;
    expect(body.model).toBe("modelo-de-teste");
    expect(body.temperature).toBe(0);
    expect(body.max_tokens).toBe(outputTokenLimit(3));
    expect(body.messages).toHaveLength(1);
    expect(body.messages[0]?.role).toBe("user");
    const [instruction, file] = body.messages[0]?.content ?? [];
    expect(instruction?.type).toBe("text");
    expect(instruction?.text).toContain("literalmente");
    expect(instruction?.text).toContain("português do Brasil");
    expect(instruction?.text).toContain(`devem devolver exatamente ${NO_SPEECH_SENTINEL} e nada mais`);
    expect(instruction?.text).toMatch(/Silêncio, ruído de fundo, chiado, digitação, música ou respiração sem palavras/);
    expect(instruction?.text).toMatch(/proibido preencher trecho mudo com saudação/);
    expect(file).toEqual({ type: "file", file: { data: Buffer.from([1, 2, 3]).toString("base64"), media_type: "audio/webm", filename: "trecho.webm" } });
    expect(JSON.stringify(body)).not.toContain("input_audio");
  });

  it("manda o que o Firefox grava como audio/ogg", async () => {
    const { fetchImpl, calls } = replying("bom dia");
    const transcriber = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl });
    await transcriber.transcribe({ audio: new Uint8Array([7]), mime: "audio/ogg; codecs=opus", language: "pt" });
    expect(calls[0]?.url).toBe("https://ai-gateway.vercel.sh/v1/chat/completions");
    const body = JSON.parse(calls[0]?.init.body as string) as SentBody;
    expect(body.messages[0]?.content[1]?.file).toMatchObject({ media_type: "audio/ogg", filename: "trecho.ogg" });
  });

  it("a sentinela de trecho sem fala vira texto vazio", async () => {
    for (const answer of [NO_SPEECH_SENTINEL, " [Sem fala]. ", "[sem  fala]\n", "sem fala", "(sem fala)", "..."]) {
      const transcriber = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying(answer).fetchImpl });
      expect(await transcriber.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" })).toBe("");
    }
  });

  it("tira a sentinela que veio grudada numa fala de verdade", () => {
    expect(cleanTranscription("vamos fechar o piloto [sem fala]")).toBe("vamos fechar o piloto");
    expect(cleanTranscription("fiquei sem fala quando vi o número")).toBe("fiquei sem fala quando vi o número");
  });

  it("descarta recusa ou explicação no lugar da transcrição", async () => {
    const refusals = [
      "Desculpe, não consigo transcrever este áudio.",
      "Não foi possível transcrever o áudio fornecido.",
      "O áudio fornecido não contém fala compreensível.",
      "I'm sorry, but I can't process audio files.",
      "The audio provided does not contain any speech.",
      "Como um modelo de linguagem, não posso ouvir o arquivo de áudio.",
    ];
    for (const refusal of refusals) {
      expect(looksLikeRefusal(refusal), refusal).toBe(true);
      const transcriber = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying(refusal).fetchImpl });
      expect(await transcriber.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" })).toBe("");
    }
  });

  it("não confunde fala de reunião com recusa", () => {
    const spoken = [
      "Desculpa, meu áudio travou, pode repetir?",
      "Desculpe, não consegui ouvir o final.",
      "Não consigo entrar na reunião de amanhã, podemos passar para quinta?",
      "Infelizmente o piloto atrasou duas semanas.",
      "Sorry, I was on mute.",
      "O arquivo está na pasta do time.",
    ];
    for (const line of spoken) {
      expect(looksLikeRefusal(line), line).toBe(false);
      expect(cleanTranscription(line)).toBe(line);
    }
    const long = `Desculpe, não consigo transcrever agora porque estou no trânsito. ${"Seguimos com a pauta. ".repeat(20)}`.trim();
    expect(looksLikeRefusal(long)).toBe(false);
  });

  it("fala curta inventada sobre um arquivo do tamanho de silêncio vira texto vazio", async () => {
    const silentFiveSeconds = new Uint8Array(1301);
    const invented = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying("e aí, tudo bem?").fetchImpl });
    expect(await invented.transcribe({ audio: silentFiveSeconds, mime: "audio/ogg;codecs=opus", language: "pt", durationMs: 5000 })).toBe("");
    const thanks = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying("Obrigado.").fetchImpl });
    expect(await thanks.transcribe({ audio: new Uint8Array(6976), mime: "audio/ogg;codecs=opus", language: "pt", durationMs: 30_000 })).toBe("");
  });

  it("a barreira de tamanho não mexe em fala de verdade nem em trecho sem duração confiável", async () => {
    const spoken = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying("e aí, tudo bem?").fetchImpl });
    expect(await spoken.transcribe({ audio: new Uint8Array(80_000), mime: "audio/webm;codecs=opus", language: "pt", durationMs: 5000 })).toBe("e aí, tudo bem?");
    expect(await spoken.transcribe({ audio: new Uint8Array(1301), mime: "audio/ogg;codecs=opus", language: "pt" })).toBe("e aí, tudo bem?");
    expect(await spoken.transcribe({ audio: new Uint8Array(400), mime: "audio/ogg;codecs=opus", language: "pt", durationMs: 1000 })).toBe("e aí, tudo bem?");
    const long = "vamos fechar a lista das cinco escolas do piloto até amanhã cedo";
    const longAnswer = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying(long).fetchImpl });
    expect(await longAnswer.transcribe({ audio: new Uint8Array(1301), mime: "audio/ogg;codecs=opus", language: "pt", durationMs: 5000 })).toBe(long);
  });

  it("o limiar de tamanho fica acima do silêncio medido e abaixo de meio segundo de fala num trecho de 30 s", () => {
    expect(SILENT_BYTES_PER_SECOND).toBe(500);
    expect(sizeLooksSilent(1301, 5000)).toBe(true);
    expect(sizeLooksSilent(6976, 30_000)).toBe(true);
    expect(sizeLooksSilent(110, 5000)).toBe(true);
    expect(sizeLooksSilent(6976 + 8100, 30_000)).toBe(false);
    expect(sizeLooksSilent(80_000, 5000)).toBe(false);
    expect(sizeLooksSilent(1301, undefined)).toBe(false);
    expect(sizeLooksSilent(1301, Number.NaN)).toBe(false);
    expect(looksInventedOverSilence("", 1301, 5000)).toBe(false);
    expect(looksInventedOverSilence("sim", 1301, 5000)).toBe(true);
  });

  it("aceita a resposta em partes de texto", async () => {
    const transcriber = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying([{ type: "text", text: "piloto em " }, { type: "text", text: "cinco escolas" }]).fetchImpl });
    expect(await transcriber.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" })).toBe("piloto em cinco escolas");
  });

  it("vira erro quando o serviço recusa, quando não há resposta e quando a resposta vem cortada", async () => {
    const input = { audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" };
    const refused = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: async () => new Response("modelo desconhecido", { status: 404 }) });
    await expect(refused.transcribe(input)).rejects.toThrow(/404/);
    const empty = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: async () => new Response(JSON.stringify({ choices: [] }), { status: 200 }) });
    await expect(empty.transcribe(input)).rejects.toThrow(/sem resposta/);
    const cut = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying("vamos de pil", "length").fetchImpl });
    await expect(cut.transcribe(input)).rejects.toThrow(/cortada/);
    const blank = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: replying("", "length").fetchImpl });
    await expect(blank.transcribe(input)).rejects.toThrow(/vazia/);
    const offline = gatewayChatTranscriber({ apiKey: "k", model: "m", fetchImpl: async () => { throw new Error("fora do ar"); } });
    await expect(offline.transcribe(input)).rejects.toThrow(/fora do ar/);
  });

  it("o limite de tokens cresce com o trecho e tem piso e teto", () => {
    expect(outputTokenLimit(1)).toBe(2048);
    expect(outputTokenLimit(480_000)).toBe(2560);
    expect(outputTokenLimit(1_200_000)).toBeGreaterThan(outputTokenLimit(600_000));
    expect(outputTokenLimit(12 * 1024 * 1024)).toBe(8192);
  });

  it("com a chave do gateway o modelo padrão já transcreve, e a variável troca o modelo", () => {
    expect(configuredTranscriber({})).toBeNull();
    expect(configuredTranscriber({ AVEIA_TRANSCRIBE_MODEL: "m" })).toBeNull();
    expect(DEFAULT_TRANSCRIBE_MODEL).toBe("google/gemini-2.5-flash-lite");
    expect(configuredTranscriber({ AI_GATEWAY_API_KEY: "k" })?.id).toBe("google/gemini-2.5-flash-lite");
    expect(configuredTranscriber({ AI_GATEWAY_API_KEY: "k", AVEIA_TRANSCRIBE_MODEL: "  " })?.id).toBe("google/gemini-2.5-flash-lite");
    expect(configuredTranscriber({ AI_GATEWAY_API_KEY: "k", AVEIA_TRANSCRIBE_MODEL: "m" })?.id).toBe("m");
  });
});
