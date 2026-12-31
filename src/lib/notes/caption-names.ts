import type { Pool } from "pg";
import { meetingCipher, meetingCiphers, readerOf, userCipher } from "../content";
import { APP_SYSTEM_SPEAKER_LABEL, TAB_SPEAKER_LABEL } from "../route-helpers";
import { isAnonymousSpeaker } from "./speakers";

export type TimedLine = { key: string; speaker: string; text: string; at: number; until?: number };
export type CaptionNaming = { byLabel: Map<string, string>; byKey: Map<string, string> };
export type MeetNaming = CaptionNaming & { participants: Map<string, string> };

const SELF_CAPTION_LABELS = new Set(["você", "voce", "you", "tú", "tu", "vous", "du"]);
const CAPTION_LAG_MS = 1500;
const TURN_LAG_MS = 400;
const SHORTEST_TURN_MS = 200;
const LINE_MIN_COVER = 0.6;
const MS_PER_WORD = 380;
const SHORTEST_LINE_MS = 1500;
const LONGEST_LINE_MS = 60_000;
const SHARED_WORD_MS = 800;
const LABEL_SHARE = 0.6;
const LABEL_MIN_MS = 1500;
const LINE_SHARE = 0.7;
const LINE_MIN_SHARED_WORDS = 2;
const OVERLAP_MARGIN_MS = 60_000;

const isMixedLabel = (speaker: string): boolean => speaker === APP_SYSTEM_SPEAKER_LABEL || speaker === TAB_SPEAKER_LABEL;

function wordsOf(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 2);
}

function spans(lines: TimedLine[], lead: number): Array<TimedLine & { from: number; to: number; words: Set<string>; timed: boolean }> {
  const sorted = [...lines].sort((left, right) => left.at - right.at);
  return sorted.map((line, index) => {
    const words = wordsOf(line.text);
    if (line.until !== undefined) {
      const from = line.at - TURN_LAG_MS;
      return { ...line, from, to: Math.max(from + SHORTEST_TURN_MS, line.until - TURN_LAG_MS), words: new Set(words), timed: true };
    }
    const spoken = Math.min(LONGEST_LINE_MS, Math.max(SHORTEST_LINE_MS, line.text.split(/\s+/).filter(Boolean).length * MS_PER_WORD));
    const next = sorted[index + 1]?.at ?? Number.POSITIVE_INFINITY;
    const from = line.at - lead;
    return { ...line, from, to: Math.max(from + SHORTEST_LINE_MS, Math.min(line.at + spoken, next)), words: new Set(words), timed: false };
  });
}

function sharedWords(left: Set<string>, right: Set<string>): number {
  let shared = 0;
  for (const word of left) if (right.has(word)) shared += 1;
  return shared;
}

function topOf(votes: Map<string, number>): { name: string; weight: number; total: number } {
  let name = "";
  let weight = 0;
  let total = 0;
  for (const [candidate, value] of votes) {
    total += value;
    if (value > weight) { name = candidate; weight = value; }
  }
  return { name, weight, total };
}

export function isSelfCaption(speaker: string): boolean {
  return SELF_CAPTION_LABELS.has(speaker.trim().toLowerCase());
}

export function matchCaptionNames(targets: TimedLine[], captions: TimedLine[]): CaptionNaming {
  const named = spans(captions.filter((line) => line.speaker.trim() && !isSelfCaption(line.speaker)), CAPTION_LAG_MS);
  const asked = spans(targets.filter((line) => isAnonymousSpeaker(line.speaker) || isMixedLabel(line.speaker)), 0);
  const byLabel = new Map<string, string>();
  const byKey = new Map<string, string>();
  if (named.length === 0 || asked.length === 0) return { byLabel, byKey };
  const labelVotes = new Map<string, Map<string, number>>();
  let first = 0;
  for (const line of asked) {
    while ((named[first]?.to ?? Number.POSITIVE_INFINITY) < line.from - LONGEST_LINE_MS) first += 1;
    const votes = new Map<string, number>();
    const sharedTop = new Map<string, number>();
    const timedTop = new Map<string, number>();
    for (const caption of named.slice(first)) {
      if (caption.from > line.to) break;
      const overlap = Math.min(line.to, caption.to) - Math.max(line.from, caption.from);
      if (overlap <= 0) continue;
      const shared = sharedWords(line.words, caption.words);
      votes.set(caption.speaker, (votes.get(caption.speaker) ?? 0) + overlap + shared * SHARED_WORD_MS);
      sharedTop.set(caption.speaker, (sharedTop.get(caption.speaker) ?? 0) + shared);
      if (caption.timed) timedTop.set(caption.speaker, (timedTop.get(caption.speaker) ?? 0) + overlap);
    }
    if (isMixedLabel(line.speaker)) {
      const top = topOf(votes);
      const covered = (timedTop.get(top.name) ?? 0) / (line.to - line.from);
      const backed = (sharedTop.get(top.name) ?? 0) >= LINE_MIN_SHARED_WORDS || covered >= LINE_MIN_COVER;
      if (top.name && top.weight >= top.total * LINE_SHARE && backed) byKey.set(line.key, top.name);
      continue;
    }
    const tally = labelVotes.get(line.speaker) ?? new Map<string, number>();
    for (const [name, value] of votes) tally.set(name, (tally.get(name) ?? 0) + value);
    labelVotes.set(line.speaker, tally);
  }
  for (const [label, tally] of labelVotes) {
    const top = topOf(tally);
    if (top.name && top.weight >= LABEL_MIN_MS && top.weight >= top.total * LABEL_SHARE) byLabel.set(label, top.name);
  }
  return { byLabel, byKey };
}

type LineRow = { key: string; speaker: string; text: string; at: Date };
type CaptionRow = LineRow & { meeting_id: string };

function mostSeenParticipants(turns: Array<{ speaker: string; participant_id: string }>): Map<string, string> {
  const seen = new Map<string, Map<string, number>>();
  for (const turn of turns) {
    if (!turn.participant_id) continue;
    const counts = seen.get(turn.speaker) ?? new Map<string, number>();
    counts.set(turn.participant_id, (counts.get(turn.participant_id) ?? 0) + 1);
    seen.set(turn.speaker, counts);
  }
  const participants = new Map<string, string>();
  for (const [speaker, counts] of seen) participants.set(speaker, topOf(counts).name);
  return participants;
}

export async function nameSpeakersFromMeet(pool: Pool, meetingId: string): Promise<MeetNaming> {
  const empty: MeetNaming = { byLabel: new Map(), byKey: new Map(), participants: new Map() };
  const meeting = await pool.query<{ owner_id: string; source: string; started_at: Date; ended_at: Date | null }>(
    "SELECT owner_id, source, started_at, ended_at FROM meetings WHERE id = $1",
    [meetingId],
  );
  const row = meeting.rows[0];
  if (!row || row.source === "captions") return empty;
  const targets = await pool.query<LineRow>(
    "SELECT key, speaker, text, at FROM transcript_lines WHERE meeting_id = $1 AND source = 'tab' ORDER BY at, id",
    [meetingId],
  );
  const cipher = await meetingCipher(pool, meetingId);
  const asked = targets.rows.map((line) => ({ key: line.key, speaker: cipher.open(line.speaker), text: cipher.open(line.text), at: line.at.getTime() }));
  if (!asked.some((line) => isAnonymousSpeaker(line.speaker) || isMixedLabel(line.speaker))) return empty;
  const endedAt = row.ended_at ?? new Date();
  const captions = await pool.query<CaptionRow>(
    `SELECT tl.meeting_id, tl.key, tl.speaker, tl.text, tl.at FROM transcript_lines tl
     JOIN meetings m ON m.id = tl.meeting_id
     WHERE m.owner_id = $1 AND m.deleted_at IS NULL
       AND (
         m.id = $2
         OR (
           m.source = 'captions'
           AND m.started_at <= $4::timestamptz + make_interval(secs => $5::double precision / 1000)
           AND COALESCE(m.ended_at, m.last_beat_at, now()) >= $3::timestamptz - make_interval(secs => $5::double precision / 1000)
         )
       )
       AND tl.source = 'caption' AND tl.speaker <> ''
       AND tl.at BETWEEN $3::timestamptz - make_interval(secs => $5::double precision / 1000) AND $4::timestamptz + make_interval(secs => $5::double precision / 1000)
     ORDER BY tl.at, tl.id`,
    [row.owner_id, meetingId, row.started_at, endedAt, OVERLAP_MARGIN_MS],
  );
  const turns = await pool.query<{ id: string; speaker: string; participant_id: string; started_at: Date; ended_at: Date }>(
    `SELECT id, speaker, participant_id, started_at, ended_at FROM speaker_turns
     WHERE owner_id = $1
       AND started_at <= $3::timestamptz + make_interval(secs => $4::double precision / 1000)
       AND ended_at >= $2::timestamptz - make_interval(secs => $4::double precision / 1000)
     ORDER BY started_at, id`,
    [row.owner_id, row.started_at, endedAt, OVERLAP_MARGIN_MS],
  );
  if (captions.rows.length === 0 && turns.rows.length === 0) return empty;
  const captionCiphers = await meetingCiphers(
    pool,
    captions.rows.map((line) => line.meeting_id),
  );
  const turnCipher = await userCipher(pool, row.owner_id);
  const openedTurns = turns.rows.map((turn) => ({ ...turn, speaker: turnCipher.open(turn.speaker) }));
  const naming = matchCaptionNames(asked, [
    ...captions.rows.map((line) => {
      const lineCipher = readerOf(captionCiphers, line.meeting_id);
      return { key: line.key, speaker: lineCipher.open(line.speaker), text: lineCipher.open(line.text), at: line.at.getTime() };
    }),
    ...openedTurns.map((turn) => ({ key: `turn-${turn.id}`, speaker: turn.speaker, text: "", at: turn.started_at.getTime(), until: turn.ended_at.getTime() })),
  ]);
  for (const [label, name] of naming.byLabel) {
    await pool.query("UPDATE transcript_lines SET speaker = $3, updated_at = now() WHERE meeting_id = $1 AND source = 'tab' AND speaker = $2", [meetingId, cipher.label(label), cipher.label(name)]);
  }
  for (const [key, name] of naming.byKey) {
    await pool.query("UPDATE transcript_lines SET speaker = $3, updated_at = now() WHERE meeting_id = $1 AND key = $2 AND source = 'tab'", [meetingId, key, cipher.label(name)]);
  }
  return { ...naming, participants: mostSeenParticipants(openedTurns) };
}
