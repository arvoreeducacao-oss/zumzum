import { allowedDomains } from "./config";
import { meetingCipher } from "./content";
import type { Db } from "./db";
import { isAllowedEmail } from "./identity";
import { ANONYMOUS_SPEAKER_PREFIX, isAnonymousSpeaker } from "./notes/speakers";

export const MIN_GAP_MS = 60_000;
export const MERGED_LINE_PREFIX = "mrg-";
export const MAX_CALL_AUDIENCE = 200;

export type Span = { from: number; to: number };

export type GapMember = { id: string; span: Span };

export type OrderedMember = { seconds: number; started_at: Date; id: string };

export function gapOrder<Member extends OrderedMember>(members: Member[]): Member[] {
  return [...members].sort((left, right) => right.seconds - left.seconds || left.started_at.getTime() - right.started_at.getTime() || left.id.localeCompare(right.id));
}

function subtract(span: Span, covered: Span[]): Span[] {
  let pieces = [span];
  for (const cut of covered) {
    pieces = pieces.flatMap((piece) => {
      if (cut.to <= piece.from || cut.from >= piece.to) return [piece];
      return [...(cut.from > piece.from ? [{ from: piece.from, to: cut.from }] : []), ...(cut.to < piece.to ? [{ from: cut.to, to: piece.to }] : [])];
    });
  }
  return pieces;
}

export function gapWindows(chosen: Span, siblings: GapMember[], minGapMs: number = MIN_GAP_MS): Map<string, Span[]> {
  const covered: Span[] = [chosen];
  const windows = new Map<string, Span[]>();
  for (const sibling of siblings) {
    const own = subtract(sibling.span, covered).filter((window) => window.to - window.from >= minGapMs);
    if (own.length === 0) continue;
    windows.set(sibling.id, own);
    covered.push(...own);
  }
  return windows;
}

function domainOf(email: string): string | null {
  const at = email.lastIndexOf("@");
  return at > 0 && at < email.length - 1 ? email.slice(at + 1) : null;
}

export function sameDomain(left: string, right: string): boolean {
  const one = domainOf(left.trim().toLowerCase());
  return one !== null && one === domainOf(right.trim().toLowerCase());
}

export async function callAudience(db: Db, chosenId: string): Promise<string[]> {
  const found = await db.query<{ email: string; recorded: boolean; owner_email: string }>(
    `WITH members AS (
       SELECT id, owner_id FROM meetings
        WHERE id = $1 OR (capture_of = $1 AND (merged_into IS NULL OR merged_into = $1))
     ), audience AS (
       SELECT u.email, true AS recorded FROM members JOIN users u ON u.id = members.owner_id
       UNION
       SELECT mp.email, false FROM meeting_participants mp WHERE mp.meeting_id IN (SELECT id FROM members)
       UNION
       SELECT COALESCE(u.email, ms.email), false FROM meeting_speakers ms LEFT JOIN users u ON u.id = ms.user_id
        WHERE ms.meeting_id IN (SELECT id FROM members) AND COALESCE(u.email, ms.email) IS NOT NULL
     )
     SELECT lower(trim(audience.email)) AS email, bool_or(audience.recorded) AS recorded, lower(owner.email) AS owner_email
       FROM audience, meetings chosen JOIN users owner ON owner.id = chosen.owner_id
      WHERE chosen.id = $1
      GROUP BY 1, 3
      ORDER BY bool_or(audience.recorded) DESC, 1`,
    [chosenId],
  );
  const domains = allowedDomains();
  return found.rows
    .filter((row) => row.email !== row.owner_email && (row.recorded || sameDomain(row.email, row.owner_email)) && isAllowedEmail(row.email, domains))
    .map((row) => row.email)
    .slice(0, MAX_CALL_AUDIENCE)
    .sort();
}

function anonymousNumber(speaker: string): number | null {
  return isAnonymousSpeaker(speaker) ? Number(speaker.slice(ANONYMOUS_SPEAKER_PREFIX.length)) : null;
}

export function renumberAnonymous(speaker: string, offset: number): string {
  const number = anonymousNumber(speaker);
  if (number === null || offset === 0) return speaker;
  return `${ANONYMOUS_SPEAKER_PREFIX}${number + offset}`;
}

type LineRow = { key: string; at: Date; source: string; speaker: string; text: string };

export async function copyGapLines(db: Db, fromId: string, toId: string, windows: Span[]): Promise<number> {
  if (windows.length === 0) return 0;
  const lines = await db.query<LineRow>(
    `SELECT tl.key, tl.at, tl.source, tl.speaker, tl.text
       FROM transcript_lines tl
      WHERE tl.meeting_id = $1 AND tl.source IN ('mic', 'tab')
        AND EXISTS (SELECT 1 FROM unnest($2::timestamptz[], $3::timestamptz[]) AS gap(opens, closes) WHERE tl.at >= gap.opens AND tl.at < gap.closes)
      ORDER BY tl.at, tl.id`,
    [fromId, windows.map((window) => new Date(window.from)), windows.map((window) => new Date(window.to))],
  );
  if (lines.rows.length === 0) return 0;
  const from = await meetingCipher(db, fromId);
  const to = await meetingCipher(db, toId);
  const taken = await db.query<{ speaker: string }>("SELECT DISTINCT speaker FROM transcript_lines WHERE meeting_id = $1", [toId]);
  const offset = Math.max(0, ...taken.rows.map((row) => anonymousNumber(to.open(row.speaker)) ?? 0));
  const copied = await db.query(
    `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text)
     SELECT $1, $2 || line.key, line.at, line.source, line.speaker, line.text
       FROM unnest($3::text[], $4::timestamptz[], $5::text[], $6::text[], $7::text[]) AS line(key, at, source, speaker, text)
     ON CONFLICT (meeting_id, key) DO NOTHING`,
    [
      toId,
      `${MERGED_LINE_PREFIX}${fromId}-`,
      lines.rows.map((row) => row.key),
      lines.rows.map((row) => row.at),
      lines.rows.map((row) => row.source),
      lines.rows.map((row) => to.label(renumberAnonymous(from.open(row.speaker), offset))),
      lines.rows.map((row) => to.seal(from.open(row.text))),
    ],
  );
  return copied.rowCount ?? 0;
}
