import { mkdir, readFile, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { LIMITS, oneMeetingPerCallOn } from "./config";
import { meetingCipher, openStoredBytes } from "./content";
import { withTransaction, type Db } from "./db";
import { setMeetingSharing, type AudioSource } from "./meetings";
import { callAudience, copyGapLines, gapOrder, gapWindows, type Span } from "./one-meeting";

export const WAITING_CAPTURE = "waiting-capture";
export const SEALED_CAPTURING = "capturing";
export const CAPTURE_LINE_PREFIX = "cap-";
const WAITING_RECHECK_SECONDS = 30;
const CALL_MARGIN_MINUTES = 5;
const HELD_PASS_TRIES = 3;
const HELD_PASS_RETRY_MS = [3_000, 10_000];

export type HeldCallAudio = { meetingId: string; source: AudioSource; startedAt: number; mime: string; audio: Uint8Array };

type HeldRow = { source: AudioSource; started_at: string; mime: string; file_path: string };

export type MemberRow = {
  id: string;
  owner_id: string;
  owner_name: string;
  state: string;
  ended_reason: string | null;
  seconds: number;
  started_at: Date;
  ended_at: Date | null;
  last_beat_at: Date | null;
  updated_at: Date;
  capture_of: string | null;
  held_tab: boolean;
  sealed: boolean;
  resumed: boolean;
};

export type CaptureMember = { id: string; ownerName: string };

export type CaptureOutcome =
  | { kind: "waiting" }
  | { kind: "alone"; meeting: CaptureMember }
  | { kind: "chosen"; meeting: CaptureMember; siblings: CaptureMember[] }
  | { kind: "settled" };

export type Summarize = (meetingId: string, ownerName: string) => void;

export function heldAudioDirectory(dataDir: string): string {
  return path.join(dataDir, "held-call-audio");
}

function heldAudioPath(dataDir: string, meetingId: string, source: AudioSource, startedAt: number): string {
  return path.join(heldAudioDirectory(dataDir), meetingId, `${source}-${startedAt}.audio`);
}

async function removeFiles(paths: string[]): Promise<void> {
  await Promise.all(paths.map((filePath) => unlink(filePath).catch(() => {})));
}

export async function holdCallAudio(pool: Pool, held: HeldCallAudio, dataDir: string): Promise<void> {
  const filePath = heldAudioPath(dataDir, held.meetingId, held.source, held.startedAt);
  await mkdir(path.dirname(filePath), { recursive: true });
  await writeFile(filePath, (await meetingCipher(pool, held.meetingId)).sealBytes(held.audio));
  await pool.query(
    `INSERT INTO held_call_audio (meeting_id, source, started_at, mime, bytes, file_path)
     VALUES ($1, $2, $3, $4, $5, $6)
     ON CONFLICT (meeting_id, source, started_at) DO UPDATE SET
       mime = EXCLUDED.mime, bytes = EXCLUDED.bytes, file_path = EXCLUDED.file_path, created_at = now()`,
    [held.meetingId, held.source, held.startedAt, held.mime.slice(0, 100), held.audio.byteLength, filePath],
  );
}

export type HeldAudioRun = (source: AudioSource, input: { startedAt: number; audio: Uint8Array; mime: string }) => Promise<void>;

async function runWithRetries(work: () => Promise<void>, wait: (ms: number) => Promise<void>): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    try {
      await work();
      return;
    } catch (error) {
      if (attempt >= HELD_PASS_TRIES) throw error;
      await wait(HELD_PASS_RETRY_MS[attempt - 1] ?? HELD_PASS_RETRY_MS[HELD_PASS_RETRY_MS.length - 1]!);
    }
  }
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export async function processHeldCallAudio(pool: Pool, meetingId: string, run: HeldAudioRun, wait: (ms: number) => Promise<void> = sleep): Promise<number> {
  const held = await pool.query<HeldRow>(
    `SELECT source, started_at::text AS started_at, mime, file_path FROM held_call_audio
     WHERE meeting_id = $1 ORDER BY CASE source WHEN 'tab' THEN 0 ELSE 1 END, started_at`,
    [meetingId],
  );
  let processed = 0;
  const cipher = held.rows.length > 0 ? await meetingCipher(pool, meetingId) : null;
  for (const row of held.rows) {
    const stored = await readFile(row.file_path).catch(() => null);
    const audio = stored && cipher ? openStoredBytes(cipher, stored, `${meetingId} (${row.source})`) : null;
    if (audio) {
      await runWithRetries(() => run(row.source, { startedAt: Number(row.started_at), audio: new Uint8Array(audio), mime: row.mime }), wait).then(
        () => {
          processed += 1;
        },
        (error) => console.error(`[aveia] o áudio guardado de ${meetingId} (${row.source}) não foi transcrito depois de ${HELD_PASS_TRIES} tentativas; ficam os trechos da gravação`, error),
      );
    }
    await pool.query("DELETE FROM held_call_audio WHERE meeting_id = $1 AND source = $2 AND started_at = $3", [meetingId, row.source, row.started_at]);
    await removeFiles([row.file_path]);
  }
  return processed;
}

export async function captureRoomOf(db: Db, meetingId: string): Promise<string | null> {
  const found = await db.query<{ room: string }>(
    `SELECT t.room FROM speaker_turns t
     JOIN meetings m ON m.owner_id = t.owner_id
     WHERE m.id = $1 AND t.room <> ''
       AND t.started_at < COALESCE(m.ended_at, now()) AND t.ended_at > m.started_at
     GROUP BY t.room ORDER BY count(*) DESC, t.room LIMIT 1`,
    [meetingId],
  );
  return found.rows[0]?.room ?? null;
}

export async function lockCall(db: Db, meetingId: string): Promise<void> {
  const room = await captureRoomOf(db, meetingId);
  if (room) await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`capture:${room}`]);
}

const MEMBER_COLUMNS = `m.id, m.owner_id, u.name AS owner_name, m.state, m.ended_reason, m.seconds, m.started_at, m.ended_at, m.last_beat_at, m.updated_at, m.capture_of,
  (EXISTS (SELECT 1 FROM held_call_audio h WHERE h.meeting_id = m.id AND h.source = 'tab')
    OR EXISTS (SELECT 1 FROM sealed_captures c WHERE c.meeting_id = m.id AND c.held_tab)) AS held_tab,
  EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) AS sealed,
  cardinality(m.resumed_at) > 0 AS resumed`;

export const SEALED_MEMBER_FRESH_SECONDS = 90;

async function loadSelf(db: Db, meetingId: string): Promise<MemberRow | null> {
  const found = await db.query<MemberRow>(
    `SELECT ${MEMBER_COLUMNS} FROM meetings m JOIN users u ON u.id = m.owner_id WHERE m.id = $1 FOR UPDATE OF m`,
    [meetingId],
  );
  return found.rows[0] ?? null;
}

export async function loadSiblings(db: Db, meetingId: string, room: string): Promise<MemberRow[]> {
  const found = await db.query<MemberRow>(
    `SELECT ${MEMBER_COLUMNS}
     FROM meetings m
     JOIN users u ON u.id = m.owner_id
     JOIN meetings me ON me.id = $1
     WHERE m.source = 'app' AND m.deleted_at IS NULL AND m.id <> me.id AND m.owner_id <> me.owner_id AND cardinality(m.resumed_at) = 0
       AND m.started_at < COALESCE(me.ended_at, now()) AND COALESCE(m.ended_at, now()) > me.started_at
       AND EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) = EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = me.id)
       AND EXISTS (
         SELECT 1 FROM speaker_turns t
         WHERE t.owner_id = m.owner_id AND t.room = $2
           AND t.started_at < COALESCE(m.ended_at, now()) AND t.ended_at > m.started_at
       )
     ORDER BY m.started_at
     FOR UPDATE OF m`,
    [meetingId, room],
  );
  return found.rows;
}

export function stillInCall(member: Pick<MemberRow, "state" | "ended_reason" | "started_at" | "last_beat_at" | "updated_at">, now: Date): boolean {
  const freshWithin = LIMITS.appAudioTimeoutSeconds * 1000;
  if (member.state === "recording") return now.getTime() - (member.last_beat_at ?? member.started_at).getTime() < freshWithin;
  return member.state === "summarizing" && member.ended_reason === "receiving-app-audio" && now.getTime() - member.updated_at.getTime() < freshWithin;
}

export function answersPolls(member: Pick<MemberRow, "sealed" | "updated_at">, now: Date): boolean {
  return !member.sealed || now.getTime() - member.updated_at.getTime() < SEALED_MEMBER_FRESH_SECONDS * 1000;
}

export function pickCapture<Member extends Pick<MemberRow, "held_tab" | "seconds" | "started_at">>(open: Member[]): Member {
  return [...open].sort(
    (left, right) =>
      Number(right.held_tab) - Number(left.held_tab) || right.seconds - left.seconds || left.started_at.getTime() - right.started_at.getTime(),
  )[0]!;
}

function spanOf(row: Pick<MemberRow, "started_at" | "ended_at" | "updated_at">): Span {
  return { from: row.started_at.getTime(), to: (row.ended_at ?? row.updated_at).getTime() };
}

function windowsFor(chosen: MemberRow, others: MemberRow[]): Map<string, Span[]> {
  return gapWindows(
    spanOf(chosen),
    gapOrder(others).map((other) => ({ id: other.id, span: spanOf(other) })),
  );
}

function memberOf(row: MemberRow): CaptureMember {
  return { id: row.id, ownerName: row.owner_name };
}

async function discardSiblingAudio(db: Db, meetingId: string): Promise<string[]> {
  const held = await db.query<{ file_path: string }>("DELETE FROM held_call_audio WHERE meeting_id = $1 RETURNING file_path", [meetingId]);
  const chunks = await db.query<{ file_path: string | null }>(
    `WITH pending AS (
       SELECT id, file_path FROM audio_chunks WHERE meeting_id = $1 AND state = 'pending' FOR UPDATE
     )
     UPDATE audio_chunks c SET state = 'transcribed', file_path = NULL, error = NULL, updated_at = now()
     FROM pending WHERE c.id = pending.id
     RETURNING pending.file_path`,
    [meetingId],
  );
  return [...held.rows.map((row) => row.file_path), ...chunks.rows.flatMap((row) => (row.file_path ? [row.file_path] : []))];
}

function holdsTheCall(member: MemberRow): boolean {
  if (member.capture_of !== null || member.state !== "summarizing") return false;
  return member.sealed ? member.ended_reason === SEALED_CAPTURING : member.ended_reason === "stopped" || member.ended_reason === "inactivity";
}

async function callHolder(db: Db, self: MemberRow, siblings: MemberRow[]): Promise<MemberRow | null> {
  const holder = siblings.find(holdsTheCall);
  if (!holder || !self.sealed) return holder ?? null;
  const ready = await db.query<{ ready: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM sealed_captures c WHERE c.meeting_id = $1 AND c.one_meeting)
        AND EXISTS (SELECT 1 FROM sealed_captures c WHERE c.meeting_id = $2 AND c.one_meeting) AS ready`,
    [self.id, holder.id],
  );
  return ready.rows[0]?.ready ? holder : null;
}

export async function settleCapture(pool: Pool, meetingId: string, now: Date = new Date(), onChosen?: (db: Db, chosenId: string) => Promise<void>): Promise<CaptureOutcome> {
  const room = await captureRoomOf(pool, meetingId);
  const discarded: string[] = [];
  const outcome = await withTransaction(pool, async (db): Promise<CaptureOutcome> => {
    if (room) await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`capture:${room}`]);
    const self = await loadSelf(db, meetingId);
    if (!self || self.state !== "summarizing" || (self.capture_of !== null && !self.resumed)) return { kind: "settled" };
    if (self.ended_reason !== "stopped" && self.ended_reason !== "inactivity" && self.ended_reason !== WAITING_CAPTURE) return { kind: "settled" };
    const siblings = room && !self.resumed ? await loadSiblings(db, meetingId, room) : [];
    if (siblings.some((sibling) => stillInCall(sibling, now))) {
      await db.query("UPDATE meetings SET ended_reason = $2, updated_at = now() WHERE id = $1", [meetingId, WAITING_CAPTURE]);
      return { kind: "waiting" };
    }
    const holder = oneMeetingPerCallOn() ? await callHolder(db, self, siblings) : null;
    if (holder) {
      await db.query("UPDATE meetings SET capture_of = $2, ended_reason = $3, updated_at = now() WHERE id = $1", [self.id, holder.id, WAITING_CAPTURE]);
      return { kind: "waiting" };
    }
    const waiting = siblings.filter((sibling) => sibling.state === "summarizing" && sibling.ended_reason === WAITING_CAPTURE && sibling.capture_of === null);
    const chosen = pickCapture([self, ...waiting.filter((sibling) => answersPolls(sibling, now))]);
    const stopReason = chosen.ended_reason === "inactivity" ? "inactivity" : "stopped";
    await db.query("UPDATE meetings SET ended_reason = $2, updated_at = now() WHERE id = $1", [chosen.id, chosen.sealed ? SEALED_CAPTURING : stopReason]);
    const others = [self, ...waiting].filter((member) => member.id !== chosen.id);
    if (others.length === 0) return { kind: "alone", meeting: memberOf(chosen) };
    const keepsAudio = oneMeetingPerCallOn() ? windowsFor(chosen, others) : new Map<string, Span[]>();
    for (const other of others) {
      await db.query("UPDATE meetings SET capture_of = $2, ended_reason = $3, updated_at = now() WHERE id = $1", [other.id, chosen.id, WAITING_CAPTURE]);
      if (!other.sealed && !keepsAudio.has(other.id)) discarded.push(...(await discardSiblingAudio(db, other.id)));
    }
    if (onChosen) await onChosen(db, chosen.id);
    return { kind: "chosen", meeting: memberOf(chosen), siblings: others.map(memberOf) };
  });
  await removeFiles(discarded);
  return outcome;
}

export async function recordingThatCovers(db: Db, meetingId: string): Promise<string | null> {
  const room = await captureRoomOf(db, meetingId);
  if (!room) return null;
  await db.query("SELECT pg_advisory_xact_lock(hashtext($1))", [`capture:${room}`]);
  const self = await loadSelf(db, meetingId);
  if (!self) return null;
  const covers = (sibling: MemberRow) =>
    sibling.capture_of === null &&
    (sibling.state === "ready" || (sibling.state === "summarizing" && sibling.ended_reason === SEALED_CAPTURING)) &&
    !windowsFor(sibling, [self]).has(self.id);
  return (await loadSiblings(db, meetingId, room)).find(covers)?.id ?? null;
}

export async function finishAppRecording(pool: Pool, meetingId: string, summarize: Summarize, now: Date = new Date()): Promise<CaptureOutcome> {
  const outcome = await settleCapture(pool, meetingId, now);
  if (outcome.kind === "alone" || outcome.kind === "chosen") {
    summarize(outcome.meeting.id, outcome.meeting.ownerName);
    if (outcome.kind === "chosen") {
      console.log(`[aveia] uma captura por chamada: ${outcome.meeting.id} transcreve por ${outcome.siblings.map((sibling) => sibling.id).join(", ")}`);
    }
  }
  return outcome;
}

type CapturedLineRow = { key: string; at: Date; source: string; speaker: string; text: string };

export async function copyCapturedTranscript(db: Db, fromId: string, toId: string): Promise<number> {
  const room = await captureRoomOf(db, toId);
  const captured = await db.query<CapturedLineRow>(
    `WITH call AS (
       SELECT min(t.started_at) - make_interval(mins => $4) AS opens, max(t.ended_at) + make_interval(mins => $4) AS closes
       FROM speaker_turns t
       JOIN meetings m ON m.owner_id = t.owner_id
       WHERE m.id IN ($1, $2) AND t.room = $3
         AND t.started_at < COALESCE(m.ended_at, now()) AND t.ended_at > m.started_at
     ),
     own AS (
       SELECT started_at - make_interval(mins => 1) AS opens, COALESCE(ended_at, now()) + make_interval(mins => 1) AS closes
       FROM meetings WHERE id = $2
     ),
     span AS (
       SELECT COALESCE(call.opens, own.opens) AS opens, CASE WHEN call.opens IS NULL THEN own.closes ELSE call.closes END AS closes
       FROM call, own
     )
     SELECT tl.key, tl.at, tl.source, tl.speaker, tl.text
     FROM transcript_lines tl, span
     WHERE tl.meeting_id = $1 AND tl.source IN ('mic', 'tab') AND tl.at BETWEEN span.opens AND span.closes
     ORDER BY tl.at, tl.id`,
    [fromId, toId, room ?? "", CALL_MARGIN_MINUTES],
  );
  if (captured.rows.length === 0) return 0;
  const from = await meetingCipher(db, fromId);
  const to = await meetingCipher(db, toId);
  const copied = await db.query(
    `INSERT INTO transcript_lines (meeting_id, key, at, source, speaker, text)
     SELECT $1, $2 || line.key, line.at, line.source, line.speaker, line.text
     FROM unnest($3::text[], $4::timestamptz[], $5::text[], $6::text[], $7::text[]) AS line(key, at, source, speaker, text)
     ON CONFLICT (meeting_id, key) DO NOTHING`,
    [
      toId,
      CAPTURE_LINE_PREFIX,
      captured.rows.map((row) => row.key),
      captured.rows.map((row) => row.at),
      captured.rows.map((row) => row.source),
      captured.rows.map((row) => to.label(from.open(row.speaker))),
      captured.rows.map((row) => to.seal(from.open(row.text))),
    ],
  );
  const total = copied.rowCount ?? 0;
  if (total > 0) {
    await db.query("DELETE FROM transcript_lines WHERE meeting_id = $1 AND source IN ('mic', 'tab') AND NOT starts_with(key, $2)", [toId, CAPTURE_LINE_PREFIX]);
  }
  return total;
}

type GroupRow = { id: string; owner_name: string; seconds: number; started_at: Date; ended_at: Date | null; updated_at: Date; sealed: boolean };

async function callGroup(db: Db, chosenId: string): Promise<{ chosen: GroupRow; siblings: GroupRow[] } | null> {
  const found = await db.query<GroupRow & { capture_of: string | null }>(
    `SELECT m.id, u.name AS owner_name, m.seconds, m.started_at, m.ended_at, m.updated_at, m.capture_of,
            EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) AS sealed
       FROM meetings m JOIN users u ON u.id = m.owner_id
      WHERE m.id = $1 OR (m.capture_of = $1 AND ((m.merged_into IS NULL AND m.deleted_at IS NULL) OR m.merged_into = $1))`,
    [chosenId],
  );
  const chosen = found.rows.find((row) => row.id === chosenId && row.capture_of === null);
  if (!chosen) return null;
  return { chosen, siblings: found.rows.filter((row) => row.id !== chosenId && row.sealed === chosen.sealed) };
}

export async function callWindows(db: Db, chosenId: string): Promise<Map<string, Span[]>> {
  const group = await callGroup(db, chosenId);
  if (!group || group.siblings.length === 0) return new Map();
  return gapWindows(
    spanOf(group.chosen),
    gapOrder(group.siblings).map((sibling) => ({ id: sibling.id, span: spanOf(sibling) })),
  );
}

export async function unjoinedParts(db: Db, chosenId: string): Promise<string[]> {
  const windows = await callWindows(db, chosenId);
  if (windows.size === 0) return [];
  const found = await db.query<{ id: string }>(
    `SELECT m.id FROM meetings m
      WHERE m.id = ANY($1::text[]) AND m.merged_into IS NULL AND m.deleted_at IS NULL
        AND EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id)
        AND NOT EXISTS (SELECT 1 FROM sealed_capture_merges g WHERE g.to_meeting_id = $2 AND g.from_meeting_id = m.id)
      ORDER BY m.id`,
    [[...windows.keys()], chosenId],
  );
  return found.rows.map((row) => row.id);
}

export type TranscribeSibling = (meetingId: string, ownerName: string) => Promise<void>;

export async function mergeCallGaps(pool: Pool, chosenId: string, transcribe: TranscribeSibling): Promise<number> {
  if (!oneMeetingPerCallOn()) return 0;
  const group = await callGroup(pool, chosenId);
  if (!group || group.chosen.sealed || group.siblings.length === 0) return 0;
  const windows = await callWindows(pool, chosenId);
  let merged = 0;
  for (const sibling of group.siblings) {
    const own = windows.get(sibling.id);
    if (!own) continue;
    try {
      await transcribe(sibling.id, sibling.owner_name);
      merged += await withTransaction(pool, (db) => copyGapLines(db, sibling.id, chosenId, own));
    } catch (error) {
      console.error(`[aveia] one meeting per call: the part only ${sibling.id} recorded did not join ${chosenId}`, error);
    }
  }
  if (merged > 0) console.log(`[aveia] one meeting per call: ${merged} lines recorded only by the other recordings joined ${chosenId}`);
  return merged;
}

export type ConsolidatedCall = { meetingId: string; merged: string[]; audience: string[] };

export async function consolidateCall(pool: Pool, chosenId: string): Promise<ConsolidatedCall | null> {
  if (!oneMeetingPerCallOn()) return null;
  const discarded: string[] = [];
  const outcome = await withTransaction(pool, async (db): Promise<ConsolidatedCall | null> => {
    const chosen = await db.query<{ visibility: string; owner_id: string; deleted: boolean; sealed: boolean }>(
      `SELECT m.visibility, m.owner_id, m.deleted_at IS NOT NULL AS deleted, EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) AS sealed
         FROM meetings m WHERE m.id = $1 AND m.capture_of IS NULL FOR UPDATE`,
      [chosenId],
    );
    const row = chosen.rows[0];
    if (!row || row.deleted || (row.visibility !== "private" && row.visibility !== "people")) return null;
    const siblings = await db.query<{ id: string; sealed: boolean }>(
      `SELECT m.id, EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) AS sealed
         FROM meetings m WHERE m.capture_of = $1 AND m.merged_into IS NULL AND m.deleted_at IS NULL
        ORDER BY m.started_at, m.id FOR UPDATE`,
      [chosenId],
    );
    const waiting = row.sealed ? new Set(await unjoinedParts(db, chosenId)) : new Set<string>();
    const merged = siblings.rows.filter((sibling) => sibling.sealed === row.sealed && !waiting.has(sibling.id));
    if (merged.length === 0) return null;
    const audience = await callAudience(db, chosenId);
    const shared = await db.query<{ email: string }>("SELECT email FROM meeting_shares WHERE meeting_id = $1", [chosenId]);
    const emails = [...new Set([...(row.visibility === "people" ? shared.rows.map((share) => share.email) : []), ...audience])];
    await setMeetingSharing(db, chosenId, { visibility: "people", folderId: null, shareTranscript: true, emails, sharedBy: row.owner_id });
    for (const sibling of merged) {
      await db.query(
        `UPDATE meetings SET merged_into = $2, deleted_at = now(), summary_step = NULL,
           state = CASE WHEN state = 'summarizing' THEN 'ready' ELSE state END,
           ended_reason = CASE WHEN ended_reason = $3 THEN 'stopped' ELSE ended_reason END,
           updated_at = now()
         WHERE id = $1`,
        [sibling.id, chosenId, WAITING_CAPTURE],
      );
      if (!sibling.sealed) discarded.push(...(await discardSiblingAudio(db, sibling.id)));
    }
    return { meetingId: chosenId, merged: merged.map((sibling) => sibling.id), audience };
  });
  await removeFiles(discarded);
  if (outcome) console.log(`[aveia] one meeting per call: ${outcome.merged.length} copies joined ${chosenId}, shared with ${outcome.audience.length} people`);
  return outcome;
}

export async function deliverCapture(pool: Pool, chosenId: string, summarize: Summarize): Promise<string[]> {
  if (await consolidateCall(pool, chosenId)) return [];
  const waiting = await pool.query<{ id: string; owner_name: string }>(
    `SELECT m.id, u.name AS owner_name FROM meetings m JOIN users u ON u.id = m.owner_id
     WHERE m.capture_of = $1 AND m.state = 'summarizing' AND m.ended_reason = $2`,
    [chosenId, WAITING_CAPTURE],
  );
  const delivered: string[] = [];
  for (const sibling of waiting.rows) {
    const claimed = await withTransaction(pool, async (db) => {
      const marked = await db.query(
        "UPDATE meetings SET ended_reason = 'stopped', updated_at = now() WHERE id = $1 AND state = 'summarizing' AND ended_reason = $2",
        [sibling.id, WAITING_CAPTURE],
      );
      if ((marked.rowCount ?? 0) === 0) return false;
      await copyCapturedTranscript(db, chosenId, sibling.id);
      return true;
    });
    if (!claimed) continue;
    delivered.push(sibling.id);
    summarize(sibling.id, sibling.owner_name);
  }
  return delivered;
}

export async function staleCaptureWaits(pool: Pool, now: Date = new Date()): Promise<string[]> {
  const found = await pool.query<{ id: string }>(
    `SELECT id FROM meetings m
     WHERE state = 'summarizing' AND ended_reason = $1 AND capture_of IS NULL
       AND NOT EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id)
       AND updated_at < $2::timestamptz - make_interval(secs => $3)`,
    [WAITING_CAPTURE, now, WAITING_RECHECK_SECONDS],
  );
  return found.rows.map((row) => row.id);
}

export async function capturesLeftWaiting(pool: Pool): Promise<string[]> {
  const found = await pool.query<{ capture_of: string }>(
    `SELECT DISTINCT m.capture_of FROM meetings m
     JOIN meetings chosen ON chosen.id = m.capture_of
     WHERE m.state = 'summarizing' AND m.ended_reason = $1 AND chosen.state <> 'summarizing'
       AND NOT EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id)`,
    [WAITING_CAPTURE],
  );
  return found.rows.map((row) => row.capture_of);
}

export async function dropCaptionLinesCoveredByAudio(db: Db, meetingId: string): Promise<number> {
  const dropped = await db.query(
    `DELETE FROM transcript_lines tl
     USING meetings m
     WHERE tl.meeting_id = $1 AND m.id = $1 AND m.source IN ('app', 'audio') AND tl.source = 'caption'
       AND EXISTS (SELECT 1 FROM transcript_lines spoken WHERE spoken.meeting_id = $1 AND spoken.source IN ('mic', 'tab'))`,
    [meetingId],
  );
  return dropped.rowCount ?? 0;
}
