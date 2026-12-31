import { describe, expect, it } from "vitest";
import { parseProbe, segmentArguments, segmentOffsets } from "@/lib/audio-import";

describe("arquivo de áudio enviado pelo celular", () => {
  it("lê o codec e a duração do ffprobe e recusa o que não tem áudio", () => {
    const raw = JSON.stringify({ streams: [{ codec_type: "video", codec_name: "h264" }, { codec_type: "audio", codec_name: "aac" }], format: { duration: "312.48" } });
    expect(parseProbe(raw)).toEqual({ codec: "aac", durationMs: 312480 });
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: "video", codec_name: "h264" }], format: { duration: "10" } }))).toBeNull();
    expect(parseProbe(JSON.stringify({ streams: [{ codec_type: "audio", codec_name: "aac" }], format: { duration: "N/A" } }))).toBeNull();
    expect(parseProbe("não é json")).toBeNull();
  });

  it("copia o AAC do Gravador sem recodificar e recodifica o resto", () => {
    const copied = segmentArguments("/in", "/out-%04d.m4a", "aac");
    expect(copied.join(" ")).toContain("-c:a copy");
    const encoded = segmentArguments("/in", "/out-%04d.m4a", "alac");
    expect(encoded.join(" ")).toContain("-c:a aac -b:a 64k -ac 1");
    expect(encoded.join(" ")).toContain("-segment_time 120");
  });

  it("dá a cada pedaço o instante e a duração dentro da gravação", () => {
    expect(segmentOffsets(250_000, 3)).toEqual([
      { offsetMs: 0, durationMs: 120_000 },
      { offsetMs: 120_000, durationMs: 120_000 },
      { offsetMs: 240_000, durationMs: 10_000 },
    ]);
  });
});

describe("código do Atalho e plataforma do celular", () => {
  it("junta o endereço e o token num código só, sem barra sobrando", async () => {
    const { shortcutCode, phonePlatform, shareProblemMessage } = await import("@/lib/phone-recording");
    expect(shortcutCode("https://aveia.exemplo.com/", "tok_123")).toBe("https://aveia.exemplo.com#tok_123");
    expect(phonePlatform("Mozilla/5.0 (Linux; Android 15; Pixel 9)")).toBe("android");
    expect(phonePlatform("Mozilla/5.0 (iPhone; CPU iPhone OS 18_4 like Mac OS X)")).toBe("ios");
    expect(shareProblemMessage("too-big")).toContain("96 MB");
    expect(shareProblemMessage("e2e-required")).toContain("criptografia");
    expect(shareProblemMessage("qualquer")).toContain("Tente de novo");
  });
});
