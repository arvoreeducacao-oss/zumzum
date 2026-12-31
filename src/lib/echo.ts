import { meetingCipher, type ContentCipher } from "./content";
import type { Db } from "./db";

export type TimedLine = { key: string; at: number; text: string };

export const ECHO_MIN_WORDS = 4;
export const ECHO_MIN_COVERAGE = 0.8;
export const ECHO_MIN_DENSITY = 0.7;
export const ECHO_WORD_MS = 330;
export const ECHO_EARLIEST_MS = -2500;
export const ECHO_LATEST_MS = 1000;
export const ECHO_CALL_LOOKBACK_MS = 25_000;
export const ECHO_CALL_LOOKAHEAD_MS = 3_000;

export const REPEAT_MIN_WORDS = 4;
export const REPEAT_MIN_COVERAGE = 0.6;
export const REPEAT_MIN_DENSITY = 0.6;
export const REPEAT_LOOKBACK_MS = 15_000;
export const REPEAT_LOOKAHEAD_MS = 3_000;

export type SpokenLine = TimedLine & { speaker: string };

const MATCH_SCORE = 2;
const MISS_PENALTY = 1;

export function echoWords(text: string): string[] {
  return text
    .normalize("NFD")
    .replace(/\p{Diacritic}/gu, "")
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter(Boolean);
}

type CallWord = { word: string; at: number };

type Alignment = { matches: number; micStart: number; callStart: number; callEnd: number };

type Cell = { score: number; matches: number; micStart: number; callStart: number };

const EMPTY_CELL: Cell = { score: 0, matches: 0, micStart: 0, callStart: 0 };

function bestLocalAlignment(mic: string[], call: CallWord[]): Alignment | null {
  let previous: Cell[] = Array.from({ length: call.length + 1 }, () => EMPTY_CELL);
  let best: Alignment & { score: number } = { score: 0, matches: 0, micStart: 0, callStart: 0, callEnd: 0 };
  for (const [i, micWord] of mic.entries()) {
    const current: Cell[] = [EMPTY_CELL];
    for (const [j, callWord] of call.entries()) {
      const same = micWord === callWord.word;
      const diagonal = previous[j] ?? EMPTY_CELL;
      const options: { from: Cell; score: number; matched: boolean; micStart: number; callStart: number }[] = [
        { from: diagonal, score: diagonal.score + (same ? MATCH_SCORE : -MISS_PENALTY), matched: same, micStart: i, callStart: j },
        { from: previous[j + 1] ?? EMPTY_CELL, score: (previous[j + 1] ?? EMPTY_CELL).score - MISS_PENALTY, matched: false, micStart: i, callStart: j },
        { from: current[j] ?? EMPTY_CELL, score: (current[j] ?? EMPTY_CELL).score - MISS_PENALTY, matched: false, micStart: i, callStart: j },
      ];
      const winner = options.reduce((chosen, option) => (option.score > chosen.score ? option : chosen));
      if (winner.score <= 0) {
        current.push(EMPTY_CELL);
        continue;
      }
      const fresh = winner.from.score <= 0;
      const cell: Cell = {
        score: winner.score,
        matches: (fresh ? 0 : winner.from.matches) + (winner.matched ? 1 : 0),
        micStart: fresh ? winner.micStart : winner.from.micStart,
        callStart: fresh ? winner.callStart : winner.from.callStart,
      };
      current.push(cell);
      if (cell.score > best.score) best = { ...cell, callEnd: j + 1 };
    }
    previous = current;
  }
  return best.score > 0 ? best : null;
}

export function isEchoOfCall(mic: TimedLine, callLines: TimedLine[]): boolean {
  const micWords = echoWords(mic.text);
  if (micWords.length < ECHO_MIN_WORDS) return false;
  const nearby = callLines
    .filter((line) => line.at >= mic.at - ECHO_CALL_LOOKBACK_MS && line.at <= mic.at + ECHO_CALL_LOOKAHEAD_MS)
    .sort((a, b) => a.at - b.at);
  const callWords = nearby.flatMap((line) => echoWords(line.text).map((word, index) => ({ word, at: line.at + index * ECHO_WORD_MS })));
  if (callWords.length === 0) return false;
  const alignment = bestLocalAlignment(micWords, callWords);
  if (!alignment) return false;
  if (alignment.matches / micWords.length < ECHO_MIN_COVERAGE) return false;
  if (alignment.matches / (alignment.callEnd - alignment.callStart) < ECHO_MIN_DENSITY) return false;
  const firstCallWord = callWords[alignment.callStart];
  if (!firstCallWord) return false;
  const lag = mic.at + alignment.micStart * ECHO_WORD_MS - firstCallWord.at;
  return lag >= ECHO_EARLIEST_MS && lag <= ECHO_LATEST_MS;
}

const spokenWords = new WeakMap<SpokenLine, string[]>();

function wordsOfSpokenLine(line: SpokenLine): string[] {
  const known = spokenWords.get(line);
  if (known) return known;
  const words = echoWords(line.text);
  spokenWords.set(line, words);
  return words;
}

function sharedWordCount(micWords: string[], callWords: { word: string }[]): number {
  const available = new Map<string, number>();
  for (const { word } of callWords) available.set(word, (available.get(word) ?? 0) + 1);
  let shared = 0;
  for (const word of micWords) {
    const left = available.get(word) ?? 0;
    if (left === 0) continue;
    available.set(word, left - 1);
    shared += 1;
  }
  return shared;
}

export function speakerRepeatedFromCall(mic: TimedLine, callLines: SpokenLine[]): string | null {
  const micWords = echoWords(mic.text);
  if (micWords.length < REPEAT_MIN_WORDS) return null;
  const nearby = callLines
    .filter((line) => line.at >= mic.at - REPEAT_LOOKBACK_MS && line.at <= mic.at + REPEAT_LOOKAHEAD_MS)
    .sort((a, b) => a.at - b.at);
  const callWords = nearby.flatMap((line) => wordsOfSpokenLine(line).map((word) => ({ word, at: line.at, speaker: line.speaker })));
  if (callWords.length === 0) return null;
  if (sharedWordCount(micWords, callWords) < micWords.length * REPEAT_MIN_COVERAGE) return null;
  const alignment = bestLocalAlignment(micWords, callWords);
  if (!alignment) return null;
  if (alignment.matches / micWords.length < REPEAT_MIN_COVERAGE) return null;
  if (alignment.matches / (alignment.callEnd - alignment.callStart) < REPEAT_MIN_DENSITY) return null;
  return callWords[alignment.callStart]?.speaker ?? null;
}

export function findEchoedMicLines(micLines: TimedLine[], callLines: TimedLine[]): string[] {
  return micLines.filter((mic) => isEchoOfCall(mic, callLines)).map((mic) => mic.key);
}

type LineRow = { key: string; at: Date; text: string };

function toTimed(row: LineRow, cipher: ContentCipher): TimedLine {
  return { key: row.key, at: row.at.getTime(), text: cipher.open(row.text) };
}

async function callLinesAround(db: Db, meetingId: string, times: number[], cipher: ContentCipher): Promise<TimedLine[]> {
  const earliest = times.reduce((lowest, at) => Math.min(lowest, at), Number.POSITIVE_INFINITY);
  const latest = times.reduce((highest, at) => Math.max(highest, at), Number.NEGATIVE_INFINITY);
  const callRows = await db.query<LineRow>("SELECT key, at, text FROM transcript_lines WHERE meeting_id = $1 AND source = 'tab' AND at BETWEEN $2 AND $3", [
    meetingId,
    new Date(earliest - ECHO_CALL_LOOKBACK_MS),
    new Date(latest + ECHO_CALL_LOOKAHEAD_MS),
  ]);
  return callRows.rows.map((row) => toTimed(row, cipher));
}

export async function findEchoedSpeech(db: Db, meetingId: string, speech: { at: number; text: string }[]): Promise<Set<number>> {
  if (speech.length === 0) return new Set();
  const callLines = await callLinesAround(
    db,
    meetingId,
    speech.map((line) => line.at),
    await meetingCipher(db, meetingId),
  );
  if (callLines.length === 0) return new Set();
  const echoed = findEchoedMicLines(
    speech.map((line, index) => ({ key: String(index), at: line.at, text: line.text })),
    callLines,
  );
  return new Set(echoed.map(Number));
}

export async function dropEchoedMicLines(db: Db, meetingId: string, micRange?: { from: number; to: number }): Promise<number> {
  const from = micRange ? new Date(micRange.from) : new Date(0);
  const to = micRange ? new Date(micRange.to) : new Date(8.64e15);
  const micRows = await db.query<LineRow>("SELECT key, at, text FROM transcript_lines WHERE meeting_id = $1 AND source = 'mic' AND at BETWEEN $2 AND $3", [meetingId, from, to]);
  if (micRows.rows.length === 0) return 0;
  const cipher = await meetingCipher(db, meetingId);
  const callLines = await callLinesAround(
    db,
    meetingId,
    micRows.rows.map((row) => row.at.getTime()),
    cipher,
  );
  if (callLines.length === 0) return 0;
  const echoed = findEchoedMicLines(
    micRows.rows.map((row) => toTimed(row, cipher)),
    callLines,
  );
  if (echoed.length === 0) return 0;
  await db.query("DELETE FROM transcript_lines WHERE meeting_id = $1 AND source = 'mic' AND key = ANY($2::text[])", [meetingId, echoed]);
  return echoed.length;
}

export function micRangeTouchedBy(source: "mic" | "tab", at: number): { from: number; to: number } {
  return source === "mic" ? { from: at, to: at } : { from: at - ECHO_CALL_LOOKAHEAD_MS, to: at + ECHO_CALL_LOOKBACK_MS };
}
