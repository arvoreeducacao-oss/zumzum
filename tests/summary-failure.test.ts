import { describe, expect, it } from "vitest";
import { summaryFailureCopy } from "@/lib/summary-failure";

describe("mensagem de reunião sem resumo", () => {
  it("gravação por áudio com trecho pendente diz que o som ainda não virou texto", () => {
    expect(summaryFailureCopy({ summaryError: "audio-pending", source: "audio", pendingChunks: 4 }).kind).toBe("audio-pending");
    expect(summaryFailureCopy({ summaryError: "empty", source: "audio", pendingChunks: 4 }).kind).toBe("audio-pending");
    expect(summaryFailureCopy({ summaryError: "empty", source: "audio", pendingChunks: null }).kind).toBe("audio-pending");
    expect(summaryFailureCopy({ summaryError: "no-speech", source: "audio", pendingChunks: 1 }).kind).toBe("audio-pending");
  });

  it("gravação por áudio sem nenhuma fala diz isso com clareza", () => {
    const copy = summaryFailureCopy({ summaryError: "no-speech", source: "audio", pendingChunks: 0 });
    expect(copy.kind).toBe("no-speech");
    expect(copy.title).toBe("Não encontrei nenhuma fala nesta gravação");
    expect(summaryFailureCopy({ summaryError: "empty", source: "audio", pendingChunks: 0 }).kind).toBe("no-speech");
    expect(summaryFailureCopy({ summaryError: "no-speech", source: "audio", pendingChunks: null }).kind).toBe("no-speech");
  });

  it("o resto continua com a mensagem de sempre", () => {
    for (const summaryError of ["model-error", "parse-error", "no-key", null]) {
      expect(summaryFailureCopy({ summaryError, source: "audio", pendingChunks: 2 }).title).toBe("Não consegui montar o resumo");
    }
    expect(summaryFailureCopy({ summaryError: "empty", source: "captions", pendingChunks: 0 }).kind).toBe("generic");
  });

  it("nenhuma mensagem usa travessão", () => {
    for (const summaryError of ["audio-pending", "no-speech", "model-error"]) {
      const copy = summaryFailureCopy({ summaryError, source: "audio", pendingChunks: 0 });
      expect(`${copy.title}${copy.detail}${copy.short}`).not.toMatch(/[—–]/);
    }
  });

  it("ends no title or detail with a period", () => {
    for (const summaryError of ["audio-pending", "no-speech", "model-error"]) {
      const copy = summaryFailureCopy({ summaryError, source: "audio", pendingChunks: 0 });
      expect(copy.title).not.toMatch(/\.$/);
      expect(copy.detail).not.toMatch(/\.$/);
    }
  });
});
