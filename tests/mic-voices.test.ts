import { describe, expect, it } from "vitest";
import { describeMicVoices, measureMicVoices, planMicSpeakers } from "@/lib/mic-voices";

function said(speaker: number, startMs: number, endMs: number) {
  return { speaker, text: "fala", startMs, endMs };
}

describe("medição das vozes do microfone", () => {
  it("uma voz só fica com toda a fala", () => {
    const measured = measureMicVoices([said(1, 0, 4_000), said(1, 5_000, 9_000)]);
    expect(measured).toEqual({ voices: 1, biggestShare: 1, talkSeconds: 8, secondsPerVoice: [8] });
  });

  it("soma o tempo de cada voz e põe a maior primeiro", () => {
    const measured = measureMicVoices([said(1, 0, 2_000), said(2, 2_000, 10_000), said(1, 10_000, 12_000)]);
    expect(measured.voices).toBe(2);
    expect(measured.secondsPerVoice).toEqual([8, 4]);
    expect(measured.biggestShare).toBeCloseTo(8 / 12);
  });

  it("fala sem duração não divide por zero", () => {
    expect(measureMicVoices([said(1, 3_000, 3_000)])).toEqual({ voices: 1, biggestShare: 1, talkSeconds: 0, secondsPerVoice: [0] });
  });

  it("a linha do registro diz vozes, a parte da maior, o tempo de cada uma e se havia chamada", () => {
    const measured = measureMicVoices([said(1, 0, 90_000), said(2, 90_000, 100_000)]);
    expect(describeMicVoices("reuniao-1", measured, true)).toBe(
      "[aveia] medição de vozes do microfone em reuniao-1: 2 vozes, a maior com 90% de 100 s de fala (90 s, 10 s), com som da chamada",
    );
    expect(describeMicVoices("reuniao-2", measureMicVoices([said(1, 0, 1_000)]), false)).toBe(
      "[aveia] medição de vozes do microfone em reuniao-2: 1 voz, a maior com 100% de 1 s de fala (1 s), sem som da chamada",
    );
  });
});

describe("planning the speakers of the whole mic", () => {
  it("without call audio, every voice becomes anonymous, numbered in the order it first spoke", () => {
    const plan = planMicSpeakers([said(1, 0, 1_000), said(2, 1_000, 9_000), said(3, 9_000, 10_000)], false);
    expect([...plan.anonymousVoices]).toEqual([
      [1, 1],
      [2, 2],
      [3, 3],
    ]);
  });

  it("with call audio, the voice that talks the most stays with the owner and the others become anonymous", () => {
    const plan = planMicSpeakers([said(1, 0, 1_000), said(2, 1_000, 9_000), said(3, 9_000, 10_000), said(1, 10_000, 11_000)], true);
    expect([...plan.anonymousVoices]).toEqual([
      [1, 1],
      [3, 2],
    ]);
  });

  it("a single voice stays with the owner, with or without call audio", () => {
    expect(planMicSpeakers([said(1, 0, 4_000), said(1, 5_000, 9_000)], false).anonymousVoices.size).toBe(0);
    expect(planMicSpeakers([said(1, 0, 4_000)], true).anonymousVoices.size).toBe(0);
    expect(planMicSpeakers([], false).anonymousVoices.size).toBe(0);
  });

  it("a tie in talk time keeps the owner on the voice that spoke first", () => {
    expect([...planMicSpeakers([said(2, 0, 3_000), said(1, 3_000, 6_000)], true).anonymousVoices]).toEqual([[2, 1]]);
  });
});
