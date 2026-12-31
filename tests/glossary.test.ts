import { describe, expect, it } from "vitest";
import { elevenLabsTranscriber } from "@/lib/elevenlabs";
import { keytermsEnabled, toKeyterms } from "@/lib/glossary";
import { buildNotesPrompt } from "@/lib/notes/prompt";

describe("glossário do time", () => {
  it("só vira termo-chave o que a ElevenLabs aceita", () => {
    expect(
      toKeyterms([
        { term: "BNCC" },
        { term: "bncc" },
        { term: "Northwind Livros" },
        { term: "um termo com mais de cinco palavras aqui" },
        { term: "x".repeat(50) },
        { term: "chave {quebrada}" },
        { term: "  North  Pad " },
      ]),
    ).toEqual(["BNCC", "Northwind Livros", "North Pad"]);
    expect(toKeyterms(Array.from({ length: 150 }, (_, index) => ({ term: `termo ${index}` }))).length).toBe(100);
  });

  it("termos-chave só com a variável ligada", () => {
    expect(keytermsEnabled({})).toBe(false);
    expect(keytermsEnabled({ ELEVENLABS_KEYTERMS: "1" })).toBe(true);
  });

  it("o transcritor manda um campo keyterms por termo", async () => {
    let form: FormData | undefined;
    const fetcher = async (_url: string, init: RequestInit) => {
      form = init.body as FormData;
      return new Response(JSON.stringify({ text: "oi" }), { status: 200 });
    };
    await elevenLabsTranscriber({ apiKey: "k", model: "scribe_v2" }, fetcher, ["BNCC", "North Pad"]).transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" });
    expect(form?.getAll("keyterms")).toEqual(["BNCC", "North Pad"]);
    await elevenLabsTranscriber({ apiKey: "k", model: "scribe_v2" }, fetcher).transcribe({ audio: new Uint8Array([1]), mime: "audio/webm", language: "pt" });
    expect(form?.getAll("keyterms")).toEqual([]);
  });

  it("o prompt das notas leva o glossário como dado, e some quando está vazio", () => {
    const base = { title: "x", template: { name: "t", context: "", sections: [] }, myNotes: "", transcript: [], startedAt: new Date(0) };
    const withGlossary = buildNotesPrompt({ ...base, glossary: [{ term: "BNCC", note: "Base Nacional Comum Curricular" }, { term: "Órbita", note: "" }] });
    expect(withGlossary).toContain("<glossario_do_time>\n- BNCC: Base Nacional Comum Curricular\n- Órbita\n</glossario_do_time>");
    expect(buildNotesPrompt(base)).not.toContain("glossario_do_time");
  });
});
