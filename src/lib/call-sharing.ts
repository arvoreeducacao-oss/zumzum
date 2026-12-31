import { captureRoomOf, loadSiblings, SEALED_CAPTURING } from "./capture";
import type { Db } from "./db";
import { sameDomain, type Span } from "./one-meeting";

export const SHARED_MIN_RATIO = 0.5;
export const SHARED_MIN_GAIN_MS = 15_000;
export const HOLDER_SILENCE_SECONDS = 180;
export const SHARED_WAIT_LIMIT_SECONDS = 10 * 60;

export type CallPeer = {
  meetingId: string;
  ownerId: string;
  email: string;
  keyVersion: number | null;
  span: Span;
  delivered: Span | null;
  deliveredBy: string | null;
  transcribing: boolean;
  receiving: boolean;
};

export type SharedCall = { span: Span; delivered: Span | null; peers: CallPeer[] };

export function overlapMs(one: Span, other: Span): number {
  return Math.max(0, Math.min(one.to, other.to) - Math.max(one.from, other.from));
}

export function coversEnough(source: Span, target: Span): boolean {
  const length = target.to - target.from;
  return length > 0 && overlapMs(source, target) >= length * SHARED_MIN_RATIO;
}

function addsCoverage(source: Span, target: Span, delivered: Span | null): boolean {
  return delivered === null || overlapMs(source, target) > overlapMs(delivered, target) + SHARED_MIN_GAIN_MS;
}

export function transcriberFor(call: SharedCall, now: Date): CallPeer | null {
  if (now.getTime() - call.span.to > SHARED_WAIT_LIMIT_SECONDS * 1000) return null;
  const useful = call.peers.filter((peer) => peer.transcribing && coversEnough(peer.span, call.span) && addsCoverage(peer.span, call.span, call.delivered));
  return useful.sort((left, right) => overlapMs(right.span, call.span) - overlapMs(left.span, call.span) || left.meetingId.localeCompare(right.meetingId))[0] ?? null;
}

export function takesFrom(call: SharedCall, peer: CallPeer, chosenId: string): boolean {
  if (!peer.receiving || !coversEnough(call.span, peer.span)) return false;
  return peer.deliveredBy === chosenId || addsCoverage(call.span, peer.span, peer.delivered);
}

type DetailRow = { id: string; email: string; key_version: number | null; started_at: Date; ended_at: Date | null; delivered_by: string | null; delivered_from: Date | null; delivered_to: Date | null };

export async function readSharedCall(db: Db, meetingId: string, now: Date): Promise<SharedCall | null> {
  const room = await captureRoomOf(db, meetingId);
  const siblings = room ? (await loadSiblings(db, meetingId, room)).filter((sibling) => sibling.sealed) : [];
  const details = await db.query<DetailRow>(
    `SELECT m.id, lower(u.email) AS email, (SELECT max(k.version) FROM user_keys k WHERE k.user_id = u.id) AS key_version, m.started_at, m.ended_at,
            source.id AS delivered_by, source.started_at AS delivered_from, COALESCE(source.ended_at, source.updated_at) AS delivered_to
       FROM meetings m
       JOIN users u ON u.id = m.owner_id
       LEFT JOIN sealed_captures c ON c.meeting_id = m.id AND c.delivered_at IS NOT NULL
       LEFT JOIN meetings source ON source.id = c.from_meeting_id
      WHERE m.id = ANY($1::text[])`,
    [[meetingId, ...siblings.map((sibling) => sibling.id)]],
  );
  const known = new Map(details.rows.map((row) => [row.id, row]));
  const self = known.get(meetingId);
  if (!self) return null;
  const spanOf = (row: DetailRow): Span => ({ from: row.started_at.getTime(), to: (row.ended_at ?? now).getTime() });
  const deliveredOf = (row: DetailRow): Span | null => (row.delivered_from && row.delivered_to ? { from: row.delivered_from.getTime(), to: row.delivered_to.getTime() } : null);
  const peers = siblings.flatMap((sibling): CallPeer[] => {
    const row = known.get(sibling.id);
    if (!row || !sameDomain(row.email, self.email)) return [];
    const capturing = sibling.state === "summarizing" && sibling.ended_reason === SEALED_CAPTURING;
    return [
      {
        meetingId: sibling.id,
        ownerId: sibling.owner_id,
        email: row.email,
        keyVersion: row.key_version,
        span: spanOf(row),
        delivered: deliveredOf(row),
        deliveredBy: row.delivered_by,
        transcribing: capturing && sibling.held_tab && now.getTime() - sibling.updated_at.getTime() < HOLDER_SILENCE_SECONDS * 1000,
        receiving: sibling.state === "recording" || (sibling.state === "summarizing" && !capturing),
      },
    ];
  });
  return { span: spanOf(self), delivered: deliveredOf(self), peers };
}
