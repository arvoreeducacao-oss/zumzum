import { clockTime } from "./format";

export function resumeLabel(iso: string): string {
  return `Retomada às ${clockTime(iso)}`;
}

export function resumeMarks(lines: { at: string }[], resumedAt: string[] = []): Map<number, string[]> {
  const marks = new Map<number, string[]>();
  const times = lines.map((line) => Date.parse(line.at));
  for (const iso of [...resumedAt].sort((left, right) => Date.parse(left) - Date.parse(right))) {
    const at = Date.parse(iso);
    if (!Number.isFinite(at)) continue;
    const found = times.findIndex((time) => time >= at);
    const before = found === -1 ? lines.length : found;
    marks.set(before, [...(marks.get(before) ?? []), resumeLabel(iso)]);
  }
  return marks;
}
