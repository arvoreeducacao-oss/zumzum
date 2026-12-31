import { describe, expect, it } from "vitest";
import { blockPeakRms, isSilentSegment, LEVEL_BLOCK_SAMPLES, MIN_LEVEL_COVERAGE, SILENCE_PEAK_RMS } from "@/lib/silence";

function tone(amplitude: number, length: number): Float32Array {
  return Float32Array.from({ length }, (_, index) => amplitude * Math.sin((2 * Math.PI * 220 * index) / 48_000));
}

describe("nível de um trecho de áudio", () => {
  it("silêncio digital mede zero e um tom mede a amplitude sobre raiz de dois", () => {
    expect(blockPeakRms(new Float32Array(32_768))).toBe(0);
    expect(blockPeakRms(tone(0.5, 32_768))).toBeCloseTo(0.5 / Math.SQRT2, 1);
  });

  it("uma palavra curta no meio de um trecho mudo aparece no pico, sem ser diluída pela janela inteira", () => {
    const samples = new Float32Array(32_768);
    samples.set(tone(0.1, LEVEL_BLOCK_SAMPLES * 2), LEVEL_BLOCK_SAMPLES * 10);
    expect(blockPeakRms(samples)).toBeGreaterThan(0.06);
    const whole = Math.sqrt(samples.reduce((sum, value) => sum + value * value, 0) / samples.length);
    expect(whole).toBeLessThan(0.02);
  });

  it("ignora a sobra que não fecha um bloco", () => {
    expect(blockPeakRms(tone(0.5, LEVEL_BLOCK_SAMPLES - 1))).toBe(0);
  });
});

describe("decisão de descartar trecho mudo", () => {
  const full = { coveredMs: 30_000, durationMs: 30_000 };

  it("descarta silêncio digital e ruído de fundo baixo", () => {
    expect(isSilentSegment({ ...full, peakRms: 0 })).toBe(true);
    expect(isSilentSegment({ ...full, peakRms: 0.003 })).toBe(true);
    expect(isSilentSegment({ ...full, peakRms: 0.0062 })).toBe(true);
  });

  it("mantém fala baixa e tudo que encosta no limiar", () => {
    expect(SILENCE_PEAK_RMS).toBe(0.008);
    expect(isSilentSegment({ ...full, peakRms: SILENCE_PEAK_RMS })).toBe(false);
    expect(isSilentSegment({ ...full, peakRms: 0.0258 })).toBe(false);
    expect(isSilentSegment({ ...full, peakRms: 0.25 })).toBe(false);
  });

  it("sem medição suficiente não descarta nada", () => {
    expect(isSilentSegment({ peakRms: 0, coveredMs: 0, durationMs: 30_000 })).toBe(false);
    expect(isSilentSegment({ peakRms: 0, coveredMs: 30_000 * MIN_LEVEL_COVERAGE - 1, durationMs: 30_000 })).toBe(false);
    expect(isSilentSegment({ peakRms: 0, coveredMs: 30_000 * MIN_LEVEL_COVERAGE, durationMs: 30_000 })).toBe(true);
    expect(isSilentSegment({ peakRms: 0, coveredMs: 0, durationMs: 0 })).toBe(false);
    expect(isSilentSegment({ peakRms: Number.NaN, coveredMs: 30_000, durationMs: 30_000 })).toBe(false);
  });
});
