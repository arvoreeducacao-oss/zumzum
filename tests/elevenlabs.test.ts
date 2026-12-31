import { describe, expect, it } from "vitest";
import { elevenLabsSettings, elevenLabsTranscriber, groupWords, separateSpeakers, type ScribeWord } from "@/lib/elevenlabs";
import { parsePreferences } from "@/lib/preferences";

const word = (text: string, start: number, end: number, speaker: string): ScribeWord => ({ text, type: "word", start, end, speaker_id: speaker });
const space: ScribeWord = { text: " ", type: "spacing" };

function answering(payload: unknown, seen: { form?: FormData; key?: string } = {}) {
  return async (_url: string, init: RequestInit) => {
    seen.form = init.body as FormData;
    seen.key = (init.headers as Record<string, string>)["xi-api-key"];
    return new Response(JSON.stringify(payload), { status: 200, headers: { "content-type": "application/json" } });
  };
}

describe("ElevenLabs no servidor", () => {
  it("pede retenção zero em toda transcrição", async () => {
    let called = "";
    const transcriber = elevenLabsTranscriber({ apiKey: "chave", model: "scribe_v3" }, async (url: string) => {
      called = url;
      return new Response(JSON.stringify({ text: "", words: [] }), { status: 200, headers: { "content-type": "application/json" } });
    });
    await transcriber.transcribe({ audio: new Uint8Array([1, 2, 3]), mime: "audio/webm", language: "pt" });
    expect(new URL(called).searchParams.get("enable_logging")).toBe("false");
  });

  it("só existe com a chave no ambiente", () => {
    expect(elevenLabsSettings({})).toBeNull();
    expect(elevenLabsSettings({ ELEVENLABS_API_KEY: " chave " })).toEqual({ apiKey: "chave", model: "scribe_v3" });
  });

  it("junta as palavras em uma fala por vez de cada pessoa", () => {
    const lines = groupWords([
      word("Fulano,", 0.2, 0.6, "speaker_3"),
      space,
      word("concorda?", 0.7, 1.2, "speaker_3"),
      space,
      word("Concordo.", 1.6, 2.1, "speaker_0"),
      { text: "(risos)", type: "audio_event", start: 2.2, end: 2.6, speaker_id: "speaker_0" },
      space,
      word("Ótimo.", 3.0, 3.4, "speaker_3"),
    ]);
    expect(lines).toEqual([
      { speaker: 1, text: "Fulano, concorda?", startMs: 200, endMs: 1200 },
      { speaker: 2, text: "Concordo.", startMs: 1600, endMs: 2100 },
      { speaker: 1, text: "Ótimo.", startMs: 3000, endMs: 3400 },
    ]);
  });

  it("pausa longa abre fala nova da mesma pessoa", () => {
    expect(groupWords([word("Primeiro.", 0, 0.5, "a"), space, word("Depois.", 4, 4.5, "a")]).map((line) => line.startMs)).toEqual([0, 4000]);
  });

  it("transcreve um trecho sem pedir separação e devolve vazio no silêncio", async () => {
    const seen: { form?: FormData; key?: string } = {};
    const transcriber = elevenLabsTranscriber({ apiKey: "k", model: "scribe_v2" }, answering({ text: "  Bom   dia. " }, seen));
    expect(await transcriber.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm;codecs=opus", language: "pt" })).toBe("Bom dia.");
    expect(seen.key).toBe("k");
    expect(seen.form?.get("diarize")).toBeNull();
    const silent = elevenLabsTranscriber({ apiKey: "k", model: "scribe_v2" }, answering({ text: " ... " }));
    expect(await silent.transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" })).toBe("");
  });

  it("pede separação no arquivo inteiro", async () => {
    const seen: { form?: FormData } = {};
    const lines = await separateSpeakers({ apiKey: "k", model: "scribe_v2" }, { audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" }, answering({ words: [word("Oi.", 0, 0.3, "x")] }, seen));
    expect(seen.form?.get("diarize")).toBe("true");
    expect(lines).toEqual([{ speaker: 1, text: "Oi.", startMs: 0, endMs: 300 }]);
  });

  it("manda o áudio comprimido da chamada longa com o nome e o tipo certos", async () => {
    for (const [mime, name, type] of [
      ["audio/ogg; codecs=opus", "audio.ogg", "audio/ogg"],
      ["audio/mpeg", "audio.mp3", "audio/mpeg"],
      ["audio/flac", "audio.flac", "audio/flac"],
    ]) {
      const seen: { form?: FormData } = {};
      await separateSpeakers({ apiKey: "k", model: "scribe_v2" }, { audio: new Uint8Array([1]), mime: mime!, language: "pt" }, answering({ words: [] }, seen));
      const file = seen.form?.get("file") as File;
      expect([file.name, file.type]).toEqual([name, type]);
    }
  });

  it("erro da ElevenLabs vira erro, sem a chave na mensagem", async () => {
    const failing = async () => new Response("unauthorized", { status: 401 });
    await expect(separateSpeakers({ apiKey: "segredo", model: "scribe_v2" }, { audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" }, failing)).rejects.toThrow(/401/);
    await expect(separateSpeakers({ apiKey: "segredo", model: "scribe_v2" }, { audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" }, failing)).rejects.not.toThrow(/segredo/);
  });
});

describe("preferências", () => {
  it("o padrão é a ElevenLabs, e só a escolha explícita volta para o servidor", () => {
    expect(parsePreferences(null)).toEqual({ transcriber: "elevenlabs" });
    expect(parsePreferences({ transcriber: "outro" })).toEqual({ transcriber: "elevenlabs" });
    expect(parsePreferences({ transcriber: "elevenlabs" })).toEqual({ transcriber: "elevenlabs" });
    expect(parsePreferences({ transcriber: "server" })).toEqual({ transcriber: "server" });
  });
});
