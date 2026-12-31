import { meetingCipher } from "./content";
import type { Db } from "./db";
import { photosByEmail } from "./directory";
import { REPEAT_LOOKAHEAD_MS, REPEAT_LOOKBACK_MS, speakerRepeatedFromCall, type SpokenLine } from "./echo";
import { isAnonymousSpeaker } from "./notes/speakers";

export type VoiceSource = "mic" | "call";

export type VoiceHint = { source: VoiceSource; sample: string | null };

export type VoiceExcerpt = { key: string; at: string; text: string; before: { speaker: string; text: string } | null };

export type VoiceRepeats = { count: number; speaker: string };

export type VoiceInvitee = { userId: string | null; name: string; email: string; avatarUrl: string | null };

export type VoiceDetails = {
  speaker: string;
  source: VoiceSource | null;
  lineCount: number;
  firstAt: string | null;
  lastAt: string | null;
  firstKey: string | null;
  excerpts: VoiceExcerpt[];
  repeats: VoiceRepeats | null;
  invitees: VoiceInvitee[];
};

export type TranscriptRow = { key: string; speaker: string; source: string; at: Date; text: string };

const CALL_SOURCES = new Set(["tab", "caption"]);
const EXCERPT_LIMIT = 3;
const BEFORE_WINDOW_MS = 60_000;
const SAMPLE_MAX_CHARS = 160;
const EXCERPT_MAX_CHARS = 240;
const BEFORE_MAX_CHARS = 140;
const INVITEE_LIMIT = 5;

function sourceOf(lines: TranscriptRow[]): VoiceSource | null {
  const mic = lines.filter((line) => line.source === "mic").length;
  const call = lines.filter((line) => CALL_SOURCES.has(line.source)).length;
  if (mic === 0 && call === 0) return null;
  return mic >= call ? "mic" : "call";
}

function spoken(row: TranscriptRow): SpokenLine {
  return { key: row.key, at: row.at.getTime(), text: row.text, speaker: row.speaker };
}

export function callLinesOf(rows: TranscriptRow[]): SpokenLine[] {
  return rows
    .filter((row) => CALL_SOURCES.has(row.source))
    .map(spoken)
    .sort((a, b) => a.at - b.at);
}

function firstAtOrAfter(lines: SpokenLine[], at: number): number {
  let low = 0;
  let high = lines.length;
  while (low < high) {
    const middle = (low + high) >> 1;
    if (lines[middle]!.at < at) low = middle + 1;
    else high = middle;
  }
  return low;
}

function callLinesAround(callLines: SpokenLine[], at: number, speaker: string): SpokenLine[] {
  const from = firstAtOrAfter(callLines, at - REPEAT_LOOKBACK_MS);
  const to = firstAtOrAfter(callLines, at + REPEAT_LOOKAHEAD_MS + 1);
  return callLines.slice(from, to).filter((line) => line.speaker !== speaker);
}

export function repeatedLines(speaker: string, rows: TranscriptRow[], callLines: SpokenLine[] = callLinesOf(rows)): Map<string, string> {
  const repeated = new Map<string, string>();
  if (callLines.length === 0) return repeated;
  for (const row of rows) {
    if (row.speaker !== speaker || row.source !== "mic") continue;
    const nearby = callLinesAround(callLines, row.at.getTime(), speaker);
    if (nearby.length === 0) continue;
    const from = speakerRepeatedFromCall(spoken(row), nearby);
    if (from) repeated.set(row.key, from);
  }
  return repeated;
}

function mostRepeated(repeated: Map<string, string>): VoiceRepeats | null {
  if (repeated.size === 0) return null;
  const counts = new Map<string, number>();
  for (const speaker of repeated.values()) counts.set(speaker, (counts.get(speaker) ?? 0) + 1);
  const [speaker] = [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0]!;
  return { count: repeated.size, speaker };
}

function ownLines(speaker: string, rows: TranscriptRow[], repeated: Map<string, string>): TranscriptRow[] {
  return rows.filter((row) => row.speaker === speaker && !repeated.has(row.key) && row.text.trim() !== "");
}

function longestFirst(lines: TranscriptRow[]): TranscriptRow[] {
  return [...lines].sort((a, b) => b.text.trim().length - a.text.trim().length || a.at.getTime() - b.at.getTime());
}

function plain(text: string): string {
  return text.trim().replace(/\s+/g, " ");
}

function keepStart(text: string, maxChars: number): string {
  const said = plain(text);
  if (said.length <= maxChars) return said;
  const room = said.slice(0, maxChars - 1);
  const lastSpace = room.lastIndexOf(" ");
  const whole = lastSpace > maxChars / 2 ? room.slice(0, lastSpace) : room;
  return `${whole.replace(/[\s,;:]+$/, "")}…`;
}

function keepEnd(text: string, maxChars: number): string {
  const said = plain(text);
  if (said.length <= maxChars) return said;
  const room = said.slice(said.length - (maxChars - 1));
  const sentenceStart = room.search(/[.!?] \S/);
  if (sentenceStart !== -1 && sentenceStart < room.length / 2) return `…${room.slice(sentenceStart + 2)}`;
  const firstSpace = room.indexOf(" ");
  return `…${firstSpace !== -1 && firstSpace < maxChars / 2 ? room.slice(firstSpace + 1) : room}`;
}

function lineBefore(line: TranscriptRow, rows: TranscriptRow[]): { speaker: string; text: string } | null {
  const at = line.at.getTime();
  const earlier = rows.filter((row) => row.speaker !== line.speaker && row.speaker !== "" && row.text.trim() !== "" && row.at.getTime() <= at && at - row.at.getTime() <= BEFORE_WINDOW_MS);
  const last = earlier[earlier.length - 1];
  return last ? { speaker: last.speaker, text: keepEnd(last.text, BEFORE_MAX_CHARS) } : null;
}

export function describeVoice(speaker: string, rows: TranscriptRow[]): Omit<VoiceDetails, "invitees"> {
  const lines = rows.filter((row) => row.speaker === speaker);
  const source = sourceOf(lines);
  const repeated = source === "mic" ? repeatedLines(speaker, rows) : new Map<string, string>();
  const chosen = longestFirst(ownLines(speaker, rows, repeated))
    .slice(0, EXCERPT_LIMIT)
    .sort((a, b) => a.at.getTime() - b.at.getTime());
  return {
    speaker,
    source,
    lineCount: lines.length,
    firstAt: lines[0]?.at.toISOString() ?? null,
    lastAt: lines[lines.length - 1]?.at.toISOString() ?? null,
    firstKey: lines[0]?.key ?? null,
    excerpts: chosen.map((line) => ({ key: line.key, at: line.at.toISOString(), text: keepStart(line.text, EXCERPT_MAX_CHARS), before: lineBefore(line, rows) })),
    repeats: mostRepeated(repeated),
  };
}

export function voiceHintOf(speaker: string, rows: TranscriptRow[], callLines: SpokenLine[] = callLinesOf(rows)): VoiceHint | null {
  const lines = rows.filter((row) => row.speaker === speaker);
  const source = sourceOf(lines);
  if (!source) return null;
  const repeated = source === "mic" ? repeatedLines(speaker, rows, callLines) : new Map<string, string>();
  const longest = longestFirst(ownLines(speaker, rows, repeated))[0];
  return { source, sample: longest ? keepStart(longest.text, SAMPLE_MAX_CHARS) : null };
}

async function transcriptRows(db: Db, meetingId: string): Promise<TranscriptRow[]> {
  const result = await db.query<TranscriptRow>("SELECT key, speaker, source, at, text FROM transcript_lines WHERE meeting_id = $1 ORDER BY at, id", [meetingId]);
  if (result.rows.length === 0) return [];
  const cipher = await meetingCipher(db, meetingId);
  return result.rows.map((row) => ({ ...row, speaker: cipher.open(row.speaker), text: cipher.open(row.text) }));
}

export async function voiceHints(db: Db, meetingId: string, speakers: string[]): Promise<Map<string, VoiceHint>> {
  const anonymous = speakers.filter(isAnonymousSpeaker);
  const hints = new Map<string, VoiceHint>();
  if (anonymous.length === 0) return hints;
  const rows = await transcriptRows(db, meetingId);
  const callLines = callLinesOf(rows);
  for (const speaker of anonymous) {
    const hint = voiceHintOf(speaker, rows, callLines);
    if (hint) hints.set(speaker, hint);
  }
  return hints;
}

async function inviteesWithoutVoice(db: Db, meetingId: string): Promise<VoiceInvitee[]> {
  const result = await db.query<{ email: string; name: string; user_id: string | null; user_name: string | null; avatar_url: string | null }>(
    `SELECT mp.email, mp.name, u.id AS user_id, u.name AS user_name, u.avatar_url
     FROM meeting_participants mp
     JOIN meetings m ON m.id = mp.meeting_id
     JOIN users owner ON owner.id = m.owner_id
     LEFT JOIN users u ON lower(u.email) = lower(mp.email)
     WHERE mp.meeting_id = $1
       AND lower(mp.email) <> lower(owner.email)
       AND NOT EXISTS (
         SELECT 1 FROM meeting_speakers ms LEFT JOIN users linked ON linked.id = ms.user_id
         WHERE ms.meeting_id = mp.meeting_id AND (lower(ms.email) = lower(mp.email) OR lower(linked.email) = lower(mp.email))
       )
     ORDER BY mp.created_at, mp.email
     LIMIT $2`,
    [meetingId, INVITEE_LIMIT],
  );
  const photos = await photosByEmail(
    db,
    result.rows.map((row) => row.email),
  );
  return result.rows.map((row) => ({
    userId: row.user_id,
    name: row.user_name || row.name || row.email,
    email: row.email.toLowerCase(),
    avatarUrl: row.avatar_url ?? photos.get(row.email.toLowerCase()) ?? null,
  }));
}

export async function voiceDetails(db: Db, meetingId: string, speaker: string): Promise<VoiceDetails | null> {
  const rows = await transcriptRows(db, meetingId);
  if (!rows.some((row) => row.speaker === speaker)) return null;
  const described = describeVoice(speaker, rows);
  const invitees = described.source === "call" ? await inviteesWithoutVoice(db, meetingId) : [];
  return { ...described, invitees };
}

export async function dropRepeatedLines(db: Db, meetingId: string, speaker: string): Promise<number> {
  const rows = await transcriptRows(db, meetingId);
  const keys = [...repeatedLines(speaker, rows).keys()];
  if (keys.length === 0) return 0;
  const label = (await meetingCipher(db, meetingId)).label(speaker);
  const removed = await db.query("DELETE FROM transcript_lines WHERE meeting_id = $1 AND speaker = $2 AND source = 'mic' AND key = ANY($3::text[])", [meetingId, label, keys]);
  const left = await db.query("SELECT 1 FROM transcript_lines WHERE meeting_id = $1 AND speaker = $2 LIMIT 1", [meetingId, label]);
  if (left.rowCount === 0) await db.query("DELETE FROM meeting_speakers WHERE meeting_id = $1 AND speaker = $2", [meetingId, label]);
  return removed.rowCount ?? 0;
}
