import type { Pool } from "pg";
import { coversEnough, readSharedCall, takesFrom, transcriberFor } from "./call-sharing";
import { callWindows, consolidateCall, lockCall, recordingThatCovers, SEALED_CAPTURING, settleCapture, WAITING_CAPTURE } from "./capture";
import { oneMeetingPerCallOn } from "./config";
import { withTransaction, type Db } from "./db";
import { encodeBytes } from "./e2e-keys";
import { badRequest, HttpError, notFound } from "./errors";
import { setMeetingState } from "./meetings";
import { callAudience, type Span } from "./one-meeting";

export const CAPTURE_SILENCE_SECONDS = 180;
export const CAPTURE_WAIT_LIMIT_SECONDS = 45 * 60;
export const ABANDONED_WAIT_SECONDS = 10 * 60;
export const MAX_DELIVERY_CHARS = 4 * 1024 * 1024;
export const DELIVERY_BODY_BYTES = MAX_DELIVERY_CHARS + 64 * 1024;

const WRAP_BYTES = 80;
const SIGNATURE_BYTES = 64;
const SEALED_DELIVERY = /^e2e:v1:[A-Za-z0-9_-]{54,}$/;
const BASE64URL = /^[A-Za-z0-9_-]+$/;

export type SealedSibling = { meetingId: string; email: string; keyVersion: number; windows?: Span[] };

export type SealedDelivery = { fromMeetingId: string; fromEmail: string; keyVersion: number; wrap: string; sealed: string; signature: string };

export type OneMeetingChosen = { awaiting: number; merges: SealedDelivery[]; audience: string[] };

export type SealedCaptureStep =
  | { step: "wait" }
  | { step: "transcribe"; siblings: SealedSibling[]; oneMeeting?: OneMeetingChosen }
  | { step: "import"; delivery: SealedDelivery }
  | { step: "merge"; into: SealedSibling; windows: Span[] }
  | { step: "merged"; meetingId: string }
  | { step: "done" };

export type DeliveryInput = { meetingId: string; keyVersion: number; wrap: Buffer; sealed: string; signature: Buffer };

type SelfRow = { state: string; ended_reason: string | null; capture_of: string | null; merged_into: string | null; waited_seconds: number; resumed: boolean };

export type ChosenRow = { state: string; ended_reason: string | null; deleted: boolean; silent_seconds: number };

async function lockOwnSealed(db: Db, meetingId: string, ownerId: string): Promise<SelfRow> {
  const found = await db.query<SelfRow & { owner_id: string; sealed: boolean }>(
    `SELECT m.owner_id, m.state, m.ended_reason, m.capture_of, m.merged_into, cardinality(m.resumed_at) > 0 AS resumed,
            EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id) AS sealed,
            COALESCE(EXTRACT(EPOCH FROM (now() - (SELECT c.created_at FROM sealed_captures c WHERE c.meeting_id = m.id)))::int, 0) AS waited_seconds
       FROM meetings m WHERE m.id = $1 AND (m.deleted_at IS NULL OR m.merged_into IS NOT NULL) FOR UPDATE OF m`,
    [meetingId],
  );
  const row = found.rows[0];
  if (!row || row.owner_id !== ownerId) throw notFound("Não encontrei essa reunião.");
  if (!row.sealed) throw new HttpError(409, "not-sealed-meeting", "Esta reunião não é cifrada.");
  return row;
}

async function readSelf(pool: Pool, meetingId: string, ownerId: string): Promise<SelfRow> {
  return withTransaction(pool, (db) => lockOwnSealed(db, meetingId, ownerId));
}

async function openSiblings(db: Db, chosenId: string): Promise<SealedSibling[]> {
  const found = await db.query<{ id: string; email: string; key_version: number | null }>(
    `SELECT m.id, u.email, (SELECT max(k.version) FROM user_keys k WHERE k.user_id = u.id) AS key_version
       FROM meetings m
       JOIN users u ON u.id = m.owner_id
       JOIN meeting_e2e e ON e.meeting_id = m.id
      WHERE m.capture_of = $1 AND m.state = 'summarizing' AND m.ended_reason = $2 AND m.deleted_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM sealed_captures c WHERE c.meeting_id = m.id AND c.delivered_at IS NOT NULL)
      ORDER BY m.started_at, m.id`,
    [chosenId, WAITING_CAPTURE],
  );
  return found.rows.flatMap((row) => (row.key_version === null ? [] : [{ meetingId: row.id, email: row.email, keyVersion: row.key_version }]));
}

async function deliveryFor(db: Db, meetingId: string): Promise<SealedDelivery | null> {
  const found = await db.query<{ from_meeting_id: string; from_email: string; key_version: number; wrap: Buffer; sealed: string; signature: Buffer }>(
    `SELECT c.from_meeting_id, u.email AS from_email, c.key_version, c.wrap, c.sealed, c.signature
       FROM sealed_captures c
       JOIN meetings chosen ON chosen.id = c.from_meeting_id
       JOIN users u ON u.id = chosen.owner_id
      WHERE c.meeting_id = $1 AND c.delivered_at IS NOT NULL`,
    [meetingId],
  );
  const row = found.rows[0];
  if (!row) return null;
  return { fromMeetingId: row.from_meeting_id, fromEmail: row.from_email, keyVersion: row.key_version, wrap: encodeBytes(row.wrap), sealed: row.sealed, signature: encodeBytes(row.signature) };
}

async function chosenOf(db: Db, chosenId: string): Promise<ChosenRow | null> {
  const found = await db.query<ChosenRow>(
    `SELECT state, ended_reason, deleted_at IS NOT NULL AS deleted, EXTRACT(EPOCH FROM (now() - updated_at))::int AS silent_seconds
       FROM meetings WHERE id = $1`,
    [chosenId],
  );
  return found.rows[0] ?? null;
}

export function chosenGaveUp(chosen: ChosenRow | null, waitedSeconds: number): boolean {
  if (!chosen || chosen.deleted) return true;
  if (chosen.state !== "summarizing" || chosen.ended_reason !== SEALED_CAPTURING) return true;
  return chosen.silent_seconds > CAPTURE_SILENCE_SECONDS || waitedSeconds > CAPTURE_WAIT_LIMIT_SECONDS;
}

export async function isOneMeetingCall(db: Db, chosenId: string): Promise<boolean> {
  if (!oneMeetingPerCallOn()) return false;
  const found = await db.query<{ one: boolean }>(
    `SELECT EXISTS (SELECT 1 FROM sealed_captures c WHERE c.meeting_id = $1 AND c.one_meeting)
         OR EXISTS (SELECT 1 FROM meetings m WHERE m.merged_into = $1) AS one`,
    [chosenId],
  );
  return found.rows[0]?.one === true;
}

async function decideOneMeeting(db: Db, chosenId: string): Promise<void> {
  if (!oneMeetingPerCallOn()) return;
  await db.query(
    `UPDATE sealed_captures c SET one_meeting = (
       SELECT chosen.visibility IN ('private', 'people')
          AND NOT EXISTS (
            SELECT 1 FROM meetings m
             WHERE (m.id = $1 OR m.capture_of = $1) AND m.deleted_at IS NULL
               AND NOT EXISTS (SELECT 1 FROM sealed_captures own WHERE own.meeting_id = m.id AND own.one_meeting)
          )
         FROM meetings chosen WHERE chosen.id = $1
     )
     WHERE c.meeting_id = $1`,
    [chosenId],
  );
}

async function ownerKeyOf(db: Db, meetingId: string): Promise<SealedSibling | null> {
  const found = await db.query<{ email: string; key_version: number | null }>(
    `SELECT u.email, (SELECT max(k.version) FROM user_keys k WHERE k.user_id = u.id) AS key_version
       FROM meetings m JOIN users u ON u.id = m.owner_id WHERE m.id = $1`,
    [meetingId],
  );
  const row = found.rows[0];
  return row && row.key_version !== null ? { meetingId, email: row.email, keyVersion: row.key_version } : null;
}

async function mergesFor(db: Db, chosenId: string): Promise<SealedDelivery[]> {
  const found = await db.query<{ from_meeting_id: string; from_email: string; key_version: number; wrap: Buffer; sealed: string; signature: Buffer }>(
    `SELECT g.from_meeting_id, u.email AS from_email, g.key_version, g.wrap, g.sealed, g.signature
       FROM sealed_capture_merges g
       JOIN meetings sibling ON sibling.id = g.from_meeting_id
       JOIN users u ON u.id = sibling.owner_id
      WHERE g.to_meeting_id = $1 AND g.imported_at IS NULL
      ORDER BY g.delivered_at, g.from_meeting_id`,
    [chosenId],
  );
  return found.rows.map((row) => ({ fromMeetingId: row.from_meeting_id, fromEmail: row.from_email, keyVersion: row.key_version, wrap: encodeBytes(row.wrap), sealed: row.sealed, signature: encodeBytes(row.signature) }));
}

async function awaitedMerges(db: Db, chosenId: string): Promise<number> {
  const windows = await callWindows(db, chosenId);
  if (windows.size === 0) return 0;
  const found = await db.query<{ total: number }>(
    `SELECT count(*)::int AS total FROM meetings m
      WHERE m.id = ANY($1::text[]) AND m.state = 'summarizing'
        AND m.updated_at > now() - make_interval(secs => $2)
        AND NOT EXISTS (SELECT 1 FROM sealed_capture_merges g WHERE g.to_meeting_id = $3 AND g.from_meeting_id = m.id)`,
    [[...windows.keys()], CAPTURE_SILENCE_SECONDS, chosenId],
  );
  return found.rows[0]?.total ?? 0;
}

async function oneMeetingChosenStep(pool: Pool, chosenId: string): Promise<SealedCaptureStep> {
  await pool.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [chosenId]);
  return { step: "transcribe", siblings: [], oneMeeting: { awaiting: await awaitedMerges(pool, chosenId), merges: await mergesFor(pool, chosenId), audience: await callAudience(pool, chosenId) } };
}

async function takeOver(pool: Pool, meetingId: string, goneId: string): Promise<boolean> {
  return withTransaction(pool, async (db) => {
    const released = await db.query(
      "UPDATE meetings SET capture_of = NULL, ended_reason = $3, updated_at = now() WHERE id = $1 AND capture_of = $2 AND state = 'summarizing'",
      [meetingId, goneId, SEALED_CAPTURING],
    );
    if ((released.rowCount ?? 0) === 0) return false;
    await db.query("UPDATE meetings SET capture_of = $1, updated_at = now() WHERE capture_of = $2 AND id <> $1 AND merged_into IS NULL", [meetingId, goneId]);
    await db.query(
      "UPDATE meetings SET capture_of = $1, ended_reason = $3, updated_at = now() WHERE id = $2 AND state = 'summarizing' AND deleted_at IS NULL",
      [meetingId, goneId, WAITING_CAPTURE],
    );
    await db.query("UPDATE sealed_captures SET one_meeting = true WHERE meeting_id = $1", [meetingId]);
    return true;
  });
}

async function oneMeetingSiblingStep(pool: Pool, meetingId: string, self: SelfRow): Promise<SealedCaptureStep> {
  const chosenId = self.capture_of!;
  const chosen = await chosenOf(pool, chosenId);
  const chosenFinished = chosen !== null && !chosen.deleted && (chosen.state === "ready" || chosen.state === "summary-failed");
  if (self.merged_into === null && self.state === "summarizing" && !chosenFinished && chosenGaveUp(chosen, self.waited_seconds)) {
    if (await takeOver(pool, meetingId, chosenId)) {
      console.log(`[aveia] one meeting per call: ${chosenId} went silent, ${meetingId} now holds the call`);
      return oneMeetingChosenStep(pool, meetingId);
    }
    return { step: "wait" };
  }
  const windows = (await callWindows(pool, chosenId)).get(meetingId);
  const delivered = await pool.query("SELECT 1 FROM sealed_capture_merges WHERE to_meeting_id = $1 AND from_meeting_id = $2", [chosenId, meetingId]);
  const into = windows && delivered.rows.length === 0 ? await ownerKeyOf(pool, chosenId) : null;
  if (!windows || !into) return { step: "merged", meetingId: chosenId };
  await pool.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [meetingId]);
  return { step: "merge", into, windows };
}

async function siblingStep(pool: Pool, meetingId: string, self: SelfRow): Promise<SealedCaptureStep> {
  const chosenId = self.capture_of!;
  if (chosenGaveUp(await chosenOf(pool, chosenId), self.waited_seconds)) {
    const released = await pool.query(
      "UPDATE meetings SET capture_of = NULL, ended_reason = $3, updated_at = now() WHERE id = $1 AND capture_of = $2 AND state = 'summarizing'",
      [meetingId, chosenId, SEALED_CAPTURING],
    );
    if ((released.rowCount ?? 0) > 0) {
      console.log(`[aveia] one capture per call: ${chosenId} did not deliver, ${meetingId} transcribes its own audio`);
      return { step: "transcribe", siblings: [] };
    }
    return { step: "wait" };
  }
  await pool.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [meetingId]);
  return { step: "wait" };
}

async function capturingStep(pool: Pool, meetingId: string): Promise<SealedCaptureStep> {
  await pool.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [meetingId]);
  return { step: "transcribe", siblings: await openSiblings(pool, meetingId) };
}

async function stepFromRow(pool: Pool, meetingId: string, self: SelfRow): Promise<SealedCaptureStep | null> {
  if (self.capture_of !== null) {
    const delivery = await deliveryFor(pool, meetingId);
    if (delivery) return { step: "import", delivery };
    if (await isOneMeetingCall(pool, self.capture_of)) return oneMeetingSiblingStep(pool, meetingId, self);
  }
  if (self.state !== "summarizing") return { step: "transcribe", siblings: [] };
  if (self.capture_of !== null) return siblingStep(pool, meetingId, self);
  if (self.ended_reason === SEALED_CAPTURING) {
    if (await isOneMeetingCall(pool, meetingId)) return oneMeetingChosenStep(pool, meetingId);
    return capturingStep(pool, meetingId);
  }
  return null;
}

export async function ownRecordingStep(pool: Pool, meetingId: string, ownerId: string): Promise<SealedCaptureStep> {
  return withTransaction(pool, async (db): Promise<SealedCaptureStep> => {
    const self = await lockOwnSealed(db, meetingId, ownerId);
    if (self.state === "recording") throw new HttpError(409, "still-recording", "Pare a gravação antes.");
    if (self.merged_into !== null) return { step: "merged", meetingId: self.merged_into };
    if (self.state !== "summarizing") return { step: "transcribe", siblings: [] };
    if (self.ended_reason === SEALED_CAPTURING) {
      await db.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [meetingId]);
      return { step: "transcribe", siblings: [] };
    }
    const covering = await recordingThatCovers(db, meetingId);
    await db.query("DELETE FROM sealed_captures WHERE meeting_id = $1", [meetingId]);
    await db.query("UPDATE meetings SET capture_of = $2, ended_reason = $3, updated_at = now() WHERE id = $1", [meetingId, covering, SEALED_CAPTURING]);
    return { step: "transcribe", siblings: [] };
  });
}

async function startCapturing(db: Db, meetingId: string, self: SelfRow): Promise<void> {
  if (self.ended_reason === SEALED_CAPTURING) {
    await db.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [meetingId]);
    return;
  }
  const covering = self.resumed ? null : await recordingThatCovers(db, meetingId);
  await db.query("UPDATE meetings SET capture_of = $2, ended_reason = $3, updated_at = now() WHERE id = $1", [meetingId, covering, SEALED_CAPTURING]);
}

export type SharedCallAsk = { heldTab: boolean; delivering: boolean };

export async function sharedCallStep(pool: Pool, meetingId: string, ownerId: string, ask: SharedCallAsk, now: Date = new Date()): Promise<SealedCaptureStep> {
  return withTransaction(pool, async (db): Promise<SealedCaptureStep> => {
    await lockCall(db, meetingId);
    const self = await lockOwnSealed(db, meetingId, ownerId);
    if (self.state === "recording") throw new HttpError(409, "still-recording", "Pare a gravação antes.");
    if (self.merged_into !== null) return { step: "merged", meetingId: self.merged_into };
    if (self.state !== "summarizing") return { step: "transcribe", siblings: [] };
    await db.query("INSERT INTO sealed_captures (meeting_id, held_tab) VALUES ($1, $2) ON CONFLICT (meeting_id) DO UPDATE SET held_tab = EXCLUDED.held_tab, one_meeting = false", [
      meetingId,
      ask.heldTab,
    ]);
    const call = self.resumed ? null : await readSharedCall(db, meetingId, now);
    if (call && ask.delivering) {
      await startCapturing(db, meetingId, self);
      const takers = ask.heldTab ? call.peers.filter((peer) => takesFrom(call, peer, meetingId)) : [];
      return {
        step: "transcribe",
        siblings: takers.flatMap((peer) => (peer.keyVersion === null ? [] : [{ meetingId: peer.meetingId, email: peer.email, keyVersion: peer.keyVersion, windows: [peer.span] }])),
      };
    }
    const transcriber = call && self.ended_reason !== SEALED_CAPTURING ? transcriberFor(call, now) : null;
    if (transcriber) {
      await db.query("UPDATE meetings SET capture_of = $2, ended_reason = $3, updated_at = now() WHERE id = $1", [meetingId, transcriber.meetingId, WAITING_CAPTURE]);
      return { step: "wait" };
    }
    await startCapturing(db, meetingId, self);
    const usable = call?.delivered && coversEnough(call.delivered, call.span) ? await deliveryFor(db, meetingId) : null;
    return usable ? { step: "import", delivery: usable } : { step: "transcribe", siblings: [] };
  });
}

export async function sealedCaptureStep(pool: Pool, meetingId: string, ownerId: string, heldTab: boolean, now: Date = new Date(), oneMeeting = false): Promise<SealedCaptureStep> {
  const self = await withTransaction(pool, async (db) => {
    const row = await lockOwnSealed(db, meetingId, ownerId);
    if (row.state === "recording") throw new HttpError(409, "still-recording", "Pare a gravação antes.");
    await db.query(
      `INSERT INTO sealed_captures (meeting_id, held_tab, one_meeting) VALUES ($1, $2, $3)
       ON CONFLICT (meeting_id) DO UPDATE SET held_tab = EXCLUDED.held_tab,
         one_meeting = CASE WHEN EXISTS (SELECT 1 FROM meetings m WHERE m.id = $1 AND m.capture_of IS NULL AND m.ended_reason = $4) THEN sealed_captures.one_meeting ELSE EXCLUDED.one_meeting END`,
      [meetingId, heldTab, oneMeeting && oneMeetingPerCallOn(), SEALED_CAPTURING],
    );
    if (row.state === "summarizing" && row.ended_reason === "receiving-app-audio") {
      await db.query("UPDATE meetings SET ended_reason = 'stopped', updated_at = now() WHERE id = $1", [meetingId]);
      return { ...row, ended_reason: "stopped" };
    }
    return row;
  });
  if (self.resumed && self.merged_into === null) return { step: "transcribe", siblings: [] };
  const known = await stepFromRow(pool, meetingId, self);
  if (known) return known;
  const outcome = await settleCapture(pool, meetingId, now, decideOneMeeting);
  if (outcome.kind === "waiting") return { step: "wait" };
  if (outcome.kind === "alone") return { step: "transcribe", siblings: [] };
  return (await stepFromRow(pool, meetingId, await readSelf(pool, meetingId, ownerId))) ?? { step: "wait" };
}

export async function finishSealedCapture(pool: Pool, meetingId: string, ownerId: string): Promise<SealedCaptureStep> {
  const self = await readSelf(pool, meetingId, ownerId);
  const holdsOneMeeting = self.capture_of === null && self.state === "summarizing" && (await isOneMeetingCall(pool, meetingId));
  if (holdsOneMeeting) await consolidateCall(pool, meetingId);
  await withTransaction(pool, async (db) => {
    await lockOwnSealed(db, meetingId, ownerId);
    const waiting = holdsOneMeeting
      ? await db.query<{ waiting: boolean }>(
          `SELECT EXISTS (
             SELECT 1 FROM meetings s WHERE s.capture_of = $1 AND s.merged_into IS NULL AND s.deleted_at IS NULL
                AND EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = s.id)
           ) AS waiting`,
          [meetingId],
        )
      : null;
    const partsOnTheWay = waiting?.rows[0]?.waiting === true;
    await db.query("DELETE FROM sealed_captures WHERE meeting_id = $1 AND NOT ($2::boolean AND one_meeting)", [meetingId, partsOnTheWay]);
    await db.query("UPDATE meetings SET ended_reason = 'stopped', updated_at = now() WHERE id = $1 AND state = 'summarizing'", [meetingId]);
  });
  await setMeetingState(pool, meetingId, "ready", null);
  return { step: "done" };
}

function bytesOf(value: unknown, size: number, code: string): Buffer {
  if (typeof value !== "string" || !BASE64URL.test(value)) throw badRequest("A entrega veio num formato que não conheço.", code);
  const bytes = Buffer.from(value, "base64url");
  if (bytes.length !== size) throw badRequest("A entrega veio num formato que não conheço.", code);
  return bytes;
}

export function parseDelivery(value: unknown): DeliveryInput {
  const entry = value as { meetingId?: unknown; keyVersion?: unknown; wrap?: unknown; sealed?: unknown; signature?: unknown };
  if (!entry || typeof entry !== "object") throw badRequest("Envie a entrega como um objeto.", "invalid-delivery");
  if (typeof entry.meetingId !== "string" || entry.meetingId.length === 0 || entry.meetingId.length > 64) throw badRequest("Informe a reunião que recebe a transcrição.", "invalid-delivery");
  if (typeof entry.keyVersion !== "number" || !Number.isInteger(entry.keyVersion) || entry.keyVersion < 1) throw badRequest("Informe a versão da chave de quem recebe.", "invalid-delivery");
  if (typeof entry.sealed !== "string" || entry.sealed.length > MAX_DELIVERY_CHARS || !SEALED_DELIVERY.test(entry.sealed)) throw badRequest("O servidor só guarda transcrição cifrada no app.", "not-sealed");
  return { meetingId: entry.meetingId, keyVersion: entry.keyVersion, wrap: bytesOf(entry.wrap, WRAP_BYTES, "invalid-delivery"), sealed: entry.sealed, signature: bytesOf(entry.signature, SIGNATURE_BYTES, "invalid-delivery") };
}

async function sharedTaker(db: Db, chosenId: string, chosen: SelfRow, takerId: string): Promise<{ key_version: number | null; owner_id: string } | null> {
  const call = chosen.resumed ? null : await readSharedCall(db, chosenId, new Date());
  const peer = call?.peers.find((one) => one.meetingId === takerId);
  return call && peer && takesFrom(call, peer, chosenId) ? { key_version: peer.keyVersion, owner_id: peer.ownerId } : null;
}

export async function saveSealedDelivery(pool: Pool, chosenId: string, ownerId: string, delivery: DeliveryInput): Promise<void> {
  await withTransaction(pool, async (db) => {
    await lockCall(db, chosenId);
    const chosen = await lockOwnSealed(db, chosenId, ownerId);
    if (chosen.state !== "summarizing" || chosen.ended_reason !== SEALED_CAPTURING) throw new HttpError(409, "not-capturing", "Esta gravação não transcreve a chamada.");
    const sibling = await db.query<{ key_version: number | null; owner_id: string }>(
      `SELECT m.owner_id, (SELECT max(k.version) FROM user_keys k WHERE k.user_id = m.owner_id) AS key_version
         FROM meetings m
         JOIN meeting_e2e e ON e.meeting_id = m.id
        WHERE m.id = $1 AND m.capture_of = $2 AND m.state = 'summarizing' AND m.ended_reason = $3 AND m.deleted_at IS NULL
        FOR UPDATE OF m`,
      [delivery.meetingId, chosenId, WAITING_CAPTURE],
    );
    const row = sibling.rows[0] ?? (await sharedTaker(db, chosenId, chosen, delivery.meetingId));
    if (!row) throw new HttpError(409, "not-waiting", "Essa pessoa não espera mais esta transcrição.");
    if (row.key_version !== delivery.keyVersion) throw new HttpError(409, "stale-key", "A chave dessa pessoa mudou. Atualize e tente de novo.");
    await db.query(
      `INSERT INTO sealed_captures (meeting_id, from_meeting_id, key_version, wrap, sealed, signature, delivered_at)
       VALUES ($1, $2, $3, $4, $5, $6, now())
       ON CONFLICT (meeting_id) DO UPDATE SET
         from_meeting_id = EXCLUDED.from_meeting_id, key_version = EXCLUDED.key_version, wrap = EXCLUDED.wrap,
         sealed = EXCLUDED.sealed, signature = EXCLUDED.signature, delivered_at = EXCLUDED.delivered_at`,
      [delivery.meetingId, chosenId, delivery.keyVersion, delivery.wrap, delivery.sealed, delivery.signature],
    );
    await db.query(
      `INSERT INTO sealed_capture_receipts (from_meeting_id, to_meeting_id, to_user_id, delivered_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (from_meeting_id, to_meeting_id) DO UPDATE SET to_user_id = EXCLUDED.to_user_id, delivered_at = EXCLUDED.delivered_at`,
      [chosenId, delivery.meetingId, row.owner_id],
    );
    await db.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [chosenId]);
  });
}

export type SealedReceipt = { email: string; name: string; deliveredAt: Date };

export async function sealedReceiptsOf(db: Db, meetingId: string): Promise<SealedReceipt[]> {
  const found = await db.query<{ email: string; name: string; delivered_at: Date }>(
    `SELECT lower(u.email) AS email, u.name, r.delivered_at
       FROM sealed_capture_receipts r
       JOIN users u ON u.id = r.to_user_id
      WHERE r.from_meeting_id = $1
      ORDER BY r.delivered_at, u.email`,
    [meetingId],
  );
  return found.rows.map((row) => ({ email: row.email, name: row.name, deliveredAt: row.delivered_at }));
}

export const MAX_PENDING_DELIVERIES = 20;

export async function pendingSealedDeliveries(pool: Pool, ownerId: string): Promise<(SealedDelivery & { meetingId: string; startedAt: number })[]> {
  const found = await pool.query<{ meeting_id: string; started_at: Date }>(
    `SELECT c.meeting_id, m.started_at FROM sealed_captures c
       JOIN meetings m ON m.id = c.meeting_id
      WHERE m.owner_id = $1 AND m.deleted_at IS NULL AND c.delivered_at IS NOT NULL
        AND m.state <> 'recording' AND NOT (m.state = 'summarizing' AND m.ended_reason = 'receiving-app-audio')
        AND NOT (m.state = 'summarizing' AND m.ended_reason = $3 AND m.updated_at > now() - make_interval(secs => $4))
      ORDER BY c.delivered_at LIMIT $2`,
    [ownerId, MAX_PENDING_DELIVERIES, SEALED_CAPTURING, CAPTURE_SILENCE_SECONDS],
  );
  const pending: (SealedDelivery & { meetingId: string; startedAt: number })[] = [];
  for (const row of found.rows) {
    const delivery = await deliveryFor(pool, row.meeting_id);
    if (delivery) pending.push({ meetingId: row.meeting_id, startedAt: row.started_at.getTime(), ...delivery });
  }
  return pending;
}

export async function releaseAbandonedSealedCaptures(pool: Pool, now: Date = new Date()): Promise<string[]> {
  const abandoned = await pool.query<{ id: string }>(
    `UPDATE meetings m SET state = 'ready', summary_step = NULL, updated_at = now()
      WHERE m.state = 'summarizing' AND m.ended_reason = $1
        AND EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id)
        AND m.updated_at < $2::timestamptz - make_interval(secs => $3)
        AND NOT EXISTS (SELECT 1 FROM sealed_captures c WHERE c.meeting_id = m.id AND c.delivered_at IS NOT NULL)
        AND NOT EXISTS (
          SELECT 1 FROM meetings chosen
           WHERE chosen.id = m.capture_of AND chosen.state = 'summarizing' AND chosen.ended_reason = $4 AND chosen.deleted_at IS NULL
        )
      RETURNING m.id`,
    [WAITING_CAPTURE, now, ABANDONED_WAIT_SECONDS, SEALED_CAPTURING],
  );
  await pool.query(
    `DELETE FROM sealed_captures c USING meetings m
      WHERE m.id = c.meeting_id AND m.state <> 'summarizing' AND c.delivered_at IS NULL
        AND c.created_at < $1::timestamptz - make_interval(secs => $2)
        AND NOT (c.one_meeting AND EXISTS (
          SELECT 1 FROM meetings s WHERE s.capture_of = c.meeting_id AND s.merged_into IS NULL AND s.deleted_at IS NULL AND s.state = 'summarizing'
        ))`,
    [now, ABANDONED_WAIT_SECONDS],
  );
  return abandoned.rows.map((row) => row.id);
}

export async function saveSealedMerge(pool: Pool, siblingId: string, ownerId: string, delivery: DeliveryInput): Promise<void> {
  await withTransaction(pool, async (db) => {
    const self = await lockOwnSealed(db, siblingId, ownerId);
    if (self.capture_of === null || self.capture_of !== delivery.meetingId || !(await isOneMeetingCall(db, self.capture_of))) {
      throw new HttpError(409, "not-merging", "Esta gravação não entra em outra reunião.");
    }
    const chosen = await db.query<{ key_version: number | null }>(
      `SELECT (SELECT max(k.version) FROM user_keys k WHERE k.user_id = m.owner_id) AS key_version
         FROM meetings m JOIN meeting_e2e e ON e.meeting_id = m.id
        WHERE m.id = $1 AND m.deleted_at IS NULL FOR UPDATE OF m`,
      [delivery.meetingId],
    );
    const row = chosen.rows[0];
    if (!row) throw new HttpError(409, "not-merging", "Esta gravação não entra em outra reunião.");
    if (row.key_version !== delivery.keyVersion) throw new HttpError(409, "stale-key", "A chave dessa pessoa mudou. Atualize e tente de novo.");
    if (!(await callWindows(db, delivery.meetingId)).has(siblingId)) throw new HttpError(409, "not-merging", "Esta gravação não entra em outra reunião.");
    await db.query(
      `INSERT INTO sealed_capture_merges (to_meeting_id, from_meeting_id, key_version, wrap, sealed, signature)
       VALUES ($1, $2, $3, $4, $5, $6)
       ON CONFLICT (to_meeting_id, from_meeting_id) DO UPDATE SET
         key_version = EXCLUDED.key_version, wrap = EXCLUDED.wrap, sealed = EXCLUDED.sealed, signature = EXCLUDED.signature,
         delivered_at = now(), imported_at = NULL`,
      [delivery.meetingId, siblingId, delivery.keyVersion, delivery.wrap, delivery.sealed, delivery.signature],
    );
    await db.query("UPDATE meetings SET updated_at = now() WHERE id = $1", [delivery.meetingId]);
  });
}

export type PendingMerge = SealedDelivery & { meetingId: string; startedAt: number };

export async function pendingSealedMerges(pool: Pool, ownerId: string): Promise<PendingMerge[]> {
  const found = await pool.query<{ meeting_id: string; started_at: Date }>(
    `SELECT DISTINCT m.id AS meeting_id, m.started_at FROM sealed_capture_merges g
       JOIN meetings m ON m.id = g.to_meeting_id
      WHERE m.owner_id = $1 AND m.deleted_at IS NULL AND m.state <> 'summarizing' AND g.imported_at IS NULL
      ORDER BY m.started_at LIMIT $2`,
    [ownerId, MAX_PENDING_DELIVERIES],
  );
  const pending: PendingMerge[] = [];
  for (const row of found.rows) {
    for (const merge of await mergesFor(pool, row.meeting_id)) pending.push({ meetingId: row.meeting_id, startedAt: row.started_at.getTime(), ...merge });
  }
  return pending;
}

export type SettledMerges = { imported: number; refused: number };

export async function settleMerges(pool: Pool, chosenId: string, ownerId: string, importedIds: string[], refusedIds: string[]): Promise<SettledMerges> {
  const settled = await withTransaction(pool, async (db): Promise<SettledMerges> => {
    const owned = await db.query("SELECT 1 FROM meetings WHERE id = $1 AND owner_id = $2 FOR UPDATE", [chosenId, ownerId]);
    if (owned.rows.length === 0) return { imported: 0, refused: 0 };
    const marked = await db.query(
      "UPDATE sealed_capture_merges SET imported_at = now() WHERE to_meeting_id = $1 AND from_meeting_id = ANY($2::text[]) AND imported_at IS NULL",
      [chosenId, importedIds],
    );
    const dropped = await db.query<{ from_meeting_id: string }>(
      "DELETE FROM sealed_capture_merges WHERE to_meeting_id = $1 AND from_meeting_id = ANY($2::text[]) RETURNING from_meeting_id",
      [chosenId, refusedIds],
    );
    const refused = dropped.rows.map((row) => row.from_meeting_id);
    if (refused.length > 0) {
      await db.query("UPDATE meetings SET merged_into = NULL, deleted_at = NULL, updated_at = now() WHERE merged_into = $1 AND id = ANY($2::text[])", [chosenId, refused]);
      console.log(`[aveia] one meeting per call: ${chosenId} refused the part of ${refused.length} recordings, which keep their own meeting`);
    }
    return { imported: marked.rowCount ?? 0, refused: refused.length };
  });
  if (settled.imported > 0 && (await isOneMeetingCall(pool, chosenId))) await consolidateCall(pool, chosenId);
  return settled;
}
