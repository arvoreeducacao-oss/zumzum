import { describe, expect, it } from "vitest";
import { summaryNowCopy, summaryProgress } from "@/lib/summary-progress";

type Subject = Parameters<typeof summaryProgress>[0];

const app = (overrides: Partial<Subject> = {}): Subject => ({ state: "summarizing", source: "app", endedReason: "stopped", summaryStep: null, captureOf: null, ...overrides });

const shape = (subject: Subject) => summaryProgress(subject)?.map((step) => `${step.step}:${step.state}`);

describe("etapas da nota depois da gravação", () => {
  it("nota pronta não mostra etapas", () => {
    expect(summaryProgress(app({ state: "ready" }))).toBeNull();
  });

  it("app ainda mandando o áudio", () => {
    expect(shape(app({ endedReason: "receiving-app-audio" }))).toEqual(["receive-audio:now", "transcribe:next", "name-speakers:next", "write-note:next"]);
  });

  it("outra pessoa da empresa ainda está na chamada", () => {
    const progress = summaryProgress(app({ endedReason: "waiting-capture" }));
    expect(progress?.map((step) => `${step.step}:${step.state}`)).toEqual(["receive-audio:done", "wait-call:now", "transcribe:next", "name-speakers:next", "write-note:next"]);
    expect(summaryNowCopy(progress ?? null).title).toBe("Esperando a chamada acabar");
  });

  it("chamada acabou e a gravação mais longa está sendo transcrita", () => {
    expect(shape(app({ endedReason: "waiting-capture", captureOf: "outra" }))).toEqual([
      "receive-audio:done",
      "wait-call:done",
      "transcribe-shared:now",
      "name-speakers:next",
      "write-note:next",
    ]);
  });

  it("transcrição recebida da outra gravação e nota sendo escrita", () => {
    expect(shape(app({ captureOf: "outra", summaryStep: "write-note" }))).toEqual(["receive-audio:done", "wait-call:done", "transcribe-shared:done", "name-speakers:done", "write-note:now"]);
  });

  it("gravação sozinha segue a etapa marcada pelo servidor", () => {
    expect(shape(app({ summaryStep: "transcribe" }))).toEqual(["receive-audio:done", "transcribe:now", "name-speakers:next", "write-note:next"]);
    expect(shape(app({ summaryStep: "name-speakers" }))).toEqual(["receive-audio:done", "transcribe:done", "name-speakers:now", "write-note:next"]);
  });

  it("gravação pelo site não tem a etapa do áudio do app", () => {
    expect(shape(app({ source: "audio", summaryStep: "write-note" }))).toEqual(["transcribe:done", "name-speakers:done", "write-note:now"]);
  });

  it("legenda e Granola não transcrevem áudio", () => {
    expect(shape(app({ source: "captions", summaryStep: "transcribe" }))).toEqual(["name-speakers:now", "write-note:next"]);
    expect(shape(app({ source: "granola" }))).toEqual(["write-note:now"]);
  });
});
