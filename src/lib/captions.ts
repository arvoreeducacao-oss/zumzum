import { LIMITS } from "./config";

export type CaptionLineInput = { key: string; speaker: string; text: string; seenAt: number };

function wordsOf(text: string): string[] {
  return text.trim().split(/\s+/).filter(Boolean);
}

function normalizeWord(word: string): string {
  return word
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^\p{L}\p{N}]/gu, "");
}

function normalizedWords(text: string): string[] {
  return wordsOf(text)
    .map(normalizeWord)
    .filter((word) => word.length > 0);
}

function startsWithWords(longer: string[], shorter: string[]): boolean {
  if (shorter.length > longer.length) return false;
  for (let index = 0; index < shorter.length; index += 1) {
    if (longer[index] !== shorter[index]) return false;
  }
  return true;
}

function containsWords(haystack: string[], needle: string[]): boolean {
  if (needle.length === 0) return true;
  for (let start = 0; start + needle.length <= haystack.length; start += 1) {
    let matches = true;
    for (let index = 0; index < needle.length; index += 1) {
      if (haystack[start + index] !== needle[index]) {
        matches = false;
        break;
      }
    }
    if (matches) return true;
  }
  return false;
}

function overlapLength(existing: string[], incoming: string[]): number {
  const longest = Math.min(existing.length, incoming.length);
  for (let size = longest; size >= 1; size -= 1) {
    let matches = true;
    for (let index = 0; index < size; index += 1) {
      if (existing[existing.length - size + index] !== incoming[index]) {
        matches = false;
        break;
      }
    }
    if (matches) return size;
  }
  return 0;
}

function sharedPrefixLength(left: string[], right: string[]): number {
  const longest = Math.min(left.length, right.length);
  let size = 0;
  while (size < longest && left[size] === right[size]) size += 1;
  return size;
}

function clampText(text: string): string {
  return text.length > LIMITS.captionTextChars ? text.slice(0, LIMITS.captionTextChars) : text;
}

export function mergeCaptionText(existingRaw: string, incomingRaw: string): string {
  const existing = existingRaw.trim();
  const incoming = incomingRaw.trim();
  if (!incoming) return existing;
  if (!existing) return clampText(incoming);
  if (existing === incoming) return existing;

  const existingWords = normalizedWords(existing);
  const incomingWords = normalizedWords(incoming);
  if (incomingWords.length === 0) return existing;
  if (existingWords.length === 0) return clampText(incoming);

  if (startsWithWords(incomingWords, existingWords)) return clampText(incoming);
  if (startsWithWords(existingWords, incomingWords)) return existing;
  if (containsWords(existingWords, incomingWords)) return existing;

  const overlap = overlapLength(existingWords, incomingWords);
  const minimumOverlap = Math.min(2, incomingWords.length);
  if (overlap >= minimumOverlap) {
    const incomingRawWords = wordsOf(incoming).filter((word) => normalizeWord(word).length > 0);
    const remainder = incomingRawWords.slice(overlap).join(" ");
    return clampText(remainder ? `${existing} ${remainder}` : existing);
  }

  const shared = sharedPrefixLength(existingWords, incomingWords);
  const shorter = Math.min(existingWords.length, incomingWords.length);
  if (shared >= Math.max(1, Math.ceil(shorter / 2))) {
    return incomingWords.length >= existingWords.length ? clampText(incoming) : existing;
  }

  return clampText(`${existing} ${incoming}`);
}

export function foldCaptionBatch(lines: CaptionLineInput[]): CaptionLineInput[] {
  const byKey = new Map<string, CaptionLineInput>();
  for (const line of lines) {
    const previous = byKey.get(line.key);
    if (!previous) {
      byKey.set(line.key, { ...line });
      continue;
    }
    byKey.set(line.key, {
      key: line.key,
      speaker: line.speaker || previous.speaker,
      text: mergeCaptionText(previous.text, line.text),
      seenAt: Math.min(previous.seenAt, line.seenAt),
    });
  }
  return [...byKey.values()];
}

function toEpochMillis(value: unknown, fallback: number): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value < 100_000_000_000 ? Math.round(value * 1000) : Math.round(value);
  }
  if (typeof value === "string" && value.trim()) {
    const numeric = Number(value);
    if (Number.isFinite(numeric) && numeric > 0) return toEpochMillis(numeric, fallback);
    const parsed = Date.parse(value);
    if (Number.isFinite(parsed)) return parsed;
  }
  return fallback;
}

export type CaptionCommand = "start" | "stop" | "";

export type CaptionBatch = {
  captions: boolean;
  inCall: boolean;
  lines: CaptionLineInput[];
  command: CaptionCommand;
  receivingAudio: boolean;
  title: string;
  tabKey: string;
};

export function parseCaptionLines(value: unknown, now: number, most: number = LIMITS.captionLinesPerBatch): CaptionLineInput[] {
  const rawLines = Array.isArray(value) ? value.slice(0, most) : [];
  const lines: CaptionLineInput[] = [];
  for (const raw of rawLines) {
    if (typeof raw !== "object" || raw === null) continue;
    const record = raw as Record<string, unknown>;
    const key = typeof record.key === "string" || typeof record.key === "number" ? String(record.key).trim() : "";
    const text = typeof record.text === "string" ? record.text.trim() : "";
    if (!key || key.length > 200 || !text) continue;
    const speaker = typeof record.speaker === "string" ? record.speaker.trim().slice(0, 120) : "";
    const seenAt = Math.min(toEpochMillis(record.seenAt, now), now + 60_000);
    lines.push({ key, speaker, text: clampText(text), seenAt });
  }
  return foldCaptionBatch(lines);
}

export function parseCaptionBatch(body: Record<string, unknown>, now: number): CaptionBatch {
  const lines = parseCaptionLines(body.lines, now);
  const command = body.command === "start" || body.command === "stop" ? body.command : "";
  const title = typeof body.title === "string" ? body.title.trim().slice(0, LIMITS.titleChars) : "";
  const rawTab =
    typeof body.tab === "string" || typeof body.tab === "number" ? String(body.tab).trim().slice(0, 100) : "";
  const tabKey = `tab:${rawTab || "sem-aba"}`;
  return {
    captions: body.captions !== false,
    inCall: body.inCall !== false,
    lines,
    command,
    receivingAudio: command === "stop" && body.audioFollows === true,
    title,
    tabKey,
  };
}
