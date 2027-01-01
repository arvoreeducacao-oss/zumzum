export const OLDEST_START_MS = 30 * 24 * 60 * 60 * 1000;

export function momentWithin(value: unknown, earliest: number, latest: number): number | null {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= earliest && value <= latest ? value : null;
}
