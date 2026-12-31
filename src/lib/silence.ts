export const SILENCE_PEAK_RMS = 0.008;
export const LEVEL_BLOCK_SAMPLES = 1024;
export const MIN_LEVEL_COVERAGE = 0.5;

export function blockPeakRms(samples: ArrayLike<number>, blockSize: number = LEVEL_BLOCK_SAMPLES): number {
  let peak = 0;
  for (let start = 0; start + blockSize <= samples.length; start += blockSize) {
    let sum = 0;
    for (let index = start; index < start + blockSize; index += 1) {
      const value = samples[index] ?? 0;
      sum += value * value;
    }
    const rms = Math.sqrt(sum / blockSize);
    if (rms > peak) peak = rms;
  }
  return peak;
}

export type SegmentLevel = { peakRms: number; coveredMs: number; durationMs: number };

export function isSilentSegment(level: SegmentLevel): boolean {
  if (!Number.isFinite(level.peakRms) || !Number.isFinite(level.coveredMs) || !Number.isFinite(level.durationMs)) return false;
  if (level.durationMs <= 0 || level.coveredMs < level.durationMs * MIN_LEVEL_COVERAGE) return false;
  return level.peakRms < SILENCE_PEAK_RMS;
}
