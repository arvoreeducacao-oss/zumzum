import type { Pool } from "pg";
import type { AgendaAttendee } from "./calendar/agenda-items";
import { allowedDomains, configuredPublicUrl } from "./config";
import { meetingCipher } from "./content";
import type { Db } from "./db";
import { HttpError } from "./errors";
import { readBodyBytes } from "./http";
import { speakerLabel, transcriptToPlainText } from "./format";
import { normalizeEmail } from "./identity";
import { meetingAttendees } from "./meeting-invitees";
import { listTranscriptLines, loadMeetingWithoutAccessCheck, type TranscriptLine } from "./meetings";
import { isSealedMeeting } from "./sealed-guard";
import { colmeiaSetting } from "./colmeia-settings";

type Env = Record<string, string | undefined>;

export const COLMEIA_SOURCE = "zumzum";
export const COLMEIA_TRANSCRIPT_CHARS = 200_000;
export const COLMEIA_BODY_BYTES = 1_000_000;
export const COLMEIA_MAX_PARTICIPANTS = 100;
export const COLMEIA_MAX_ATTEMPTS = 8;
export const COLMEIA_STALE_SENDING_MINUTES = 10;
export const COLMEIA_RETRY_STEP_MINUTES = 10;
export const COLMEIA_PENDING_DAYS = 3;
export const COLMEIA_PENDING_LIMIT = 20;
export const COLMEIA_APP_BODY_BYTES = 4 * 1024 * 1024;
export const COLMEIA_ANSWER_BYTES = 64 * 1024;
export const COLMEIA_KEEP_AUDIO_FIELD = "keepAudio";
export const COLMEIA_RESEND_BATCH = 5;
export const COLMEIA_RESEND_MAX_BATCH = 20;
const COLMEIA_RESEND_LOCK = "enxame-resend";
const COLMEIA_TIMEOUT_MS = 120_000;

export type ColmeiaTarget = { url: string; token: string; accessClientId: string | null; accessClientSecret: string | null };

export type ColmeiaLine = { speaker: string; email?: string; at: string; text: string };

export type ColmeiaConversation = {
  externalId: string;
  startedAt: string;
  minutes: number | null;
  participants: string[];
  link: string | null;
  transcript: string;
  lines?: ColmeiaLine[];
  title?: string;
  transcriptOf?: (count: number) => string;
};

export type AppLine = { speaker: string; email: string | null; startMs: number; text: string };

export const COLMEIA_APP_LINES = 20_000;
const APP_SPEAKER_CHARS = 200;

export type ColmeiaOutcome = "stored" | "ignored" | "rejected" | "failed";
export type DeliveryState = "queued" | "sending" | "sent" | "skipped" | "rejected" | "failed";
export type AudioRequestState = "requested" | "sending" | "sent" | "gone" | "failed";
export type ForwardResult = "off" | "not-forwarded" | "sealed" | "busy" | "sent" | "skipped" | "rejected" | "failed";

export type ColmeiaDeps = {
  env?: Env;
  fetcher?: typeof fetch;
  attendees?: (pool: Pool, meetingId: string) => Promise<AgendaAttendee[]>;
};

function allowedTargetUrl(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.username || url.password) return null;
    if (url.protocol === "https:") return url.toString();
    if (url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1")) return url.toString();
    return null;
  } catch {
    return null;
  }
}

export function colmeiaTarget(env: Env = process.env): ColmeiaTarget | null {
  if (colmeiaSetting(env, "AVEIA_COLMEIA")?.trim().toLowerCase() !== "on") return null;
  const url = allowedTargetUrl(colmeiaSetting(env, "COLMEIA_HOOK_URL")?.trim() ?? "");
  const token = colmeiaSetting(env, "COLMEIA_INBOUND_TOKEN")?.trim() ?? "";
  if (!url || token.length < 32) return null;
  const accessClientId = colmeiaSetting(env, "COLMEIA_ACCESS_CLIENT_ID")?.trim() || null;
  const accessClientSecret = colmeiaSetting(env, "COLMEIA_ACCESS_CLIENT_SECRET")?.trim() || null;
  return accessClientId && accessClientSecret ? { url, token, accessClientId, accessClientSecret } : { url, token, accessClientId: null, accessClientSecret: null };
}

function requestBody(conversation: ColmeiaConversation, transcript: string, lines: ColmeiaLine[] | undefined): string {
  return JSON.stringify({
    source: COLMEIA_SOURCE,
    externalId: conversation.externalId,
    channel: "meeting",
    startedAt: conversation.startedAt,
    minutes: conversation.minutes,
    participants: conversation.participants,
    link: conversation.link,
    transcript,
    ...(lines ? { lines } : {}),
  });
}

function fitsBody(body: string): boolean {
  return Buffer.byteLength(body) <= COLMEIA_BODY_BYTES;
}

function largestCount(total: number, fits: (count: number) => boolean): number {
  if (fits(total)) return total;
  let low = 0;
  let high = total;
  while (low < high) {
    const middle = Math.ceil((low + high) / 2);
    if (fits(middle)) low = middle;
    else high = middle - 1;
  }
  return low;
}

function characterCount(text: string): number {
  return Array.from(text).length;
}

export function fittedBody(conversation: ColmeiaConversation): string {
  const lines = conversation.lines;
  if (!lines || lines.length === 0) {
    const characters = Array.from(conversation.transcript).slice(0, COLMEIA_TRANSCRIPT_CHARS);
    const bodyWith = (count: number) => requestBody(conversation, characters.slice(0, count).join(""), lines);
    return bodyWith(largestCount(characters.length, (count) => fitsBody(bodyWith(count))));
  }
  const transcriptOf = conversation.transcriptOf ?? ((count: number) => transcriptToPlainText(conversation.title ?? "", lines.slice(0, count)));
  const bodyWith = (count: number) => requestBody(conversation, transcriptOf(count), lines.slice(0, count));
  const count = largestCount(lines.length, (candidate) => characterCount(transcriptOf(candidate)) <= COLMEIA_TRANSCRIPT_CHARS && fitsBody(bodyWith(candidate)));
  if (count > 0) return bodyWith(count);
  const first = Array.from(transcriptOf(1)).slice(0, COLMEIA_TRANSCRIPT_CHARS);
  const cut = (size: number) => requestBody(conversation, first.slice(0, size).join(""), []);
  return cut(largestCount(first.length, (size) => fitsBody(cut(size))));
}

export type PostResult = { outcome: ColmeiaOutcome; status: number | null; keepAudio: boolean; fields?: string[] };

const FIELD_NAME = /^[A-Za-z_][A-Za-z0-9_-]{0,39}$/;
const FIELD_KEYS = new Set(["field", "fields", "path", "paths", "param", "property"]);
const MAX_FIELDS = 5;

function fieldNameOf(value: unknown): string | null {
  if (typeof value === "string") {
    const parts = value.split(".");
    return parts.length <= 6 && parts.every((part) => FIELD_NAME.test(part) || /^\d{1,6}$/.test(part)) ? value : null;
  }
  if (Array.isArray(value) && value.length > 0 && value.length <= 6 && value.every((part) => (typeof part === "string" && FIELD_NAME.test(part)) || (typeof part === "number" && Number.isInteger(part) && part >= 0))) {
    return value.join(".");
  }
  return null;
}

function collectFields(value: unknown, found: Set<string>, depth: number): void {
  if (depth > 4 || found.size >= MAX_FIELDS || typeof value !== "object" || value === null) return;
  if (Array.isArray(value)) {
    for (const item of value.slice(0, 20)) collectFields(item, found, depth + 1);
    return;
  }
  for (const [key, item] of Object.entries(value)) {
    if (found.size >= MAX_FIELDS) return;
    if (FIELD_KEYS.has(key)) {
      const name = fieldNameOf(item);
      if (name) found.add(name);
      else if (Array.isArray(item)) for (const each of item.slice(0, MAX_FIELDS)) {
        const eachName = fieldNameOf(each);
        if (eachName && found.size < MAX_FIELDS) found.add(eachName);
      }
    } else {
      collectFields(item, found, depth + 1);
    }
  }
}

export async function rejectedFields(response: Pick<Response, "headers" | "body">): Promise<string[]> {
  try {
    const bytes = await readBodyBytes(response, COLMEIA_ANSWER_BYTES);
    if (bytes.byteLength === 0) return [];
    const found = new Set<string>();
    collectFields(JSON.parse(new TextDecoder().decode(bytes)), found, 0);
    return [...found];
  } catch {
    await response.body?.cancel().catch(() => undefined);
    return [];
  }
}

export async function postConversation(target: ColmeiaTarget, conversation: ColmeiaConversation, fetcher: typeof fetch = fetch): Promise<PostResult> {
  const headers: Record<string, string> = { "content-type": "application/json", authorization: `Bearer ${target.token}` };
  if (target.accessClientId && target.accessClientSecret) {
    headers["cf-access-client-id"] = target.accessClientId;
    headers["cf-access-client-secret"] = target.accessClientSecret;
  }
  let response: Response;
  try {
    response = await fetcher(target.url, { method: "POST", headers, body: fittedBody(conversation), redirect: "manual", signal: AbortSignal.timeout(COLMEIA_TIMEOUT_MS) });
  } catch {
    return { outcome: "failed", status: null, keepAudio: false };
  }
  if (response.status === 400 || response.status === 422) return { outcome: "rejected", status: response.status, keepAudio: false, fields: await rejectedFields(response) };
  if (response.status !== 200 && response.status !== 202) {
    await response.body?.cancel().catch(() => undefined);
    if (response.status === 413) return { outcome: "rejected", status: response.status, keepAudio: false };
    return { outcome: "failed", status: response.status, keepAudio: false };
  }
  const keepAudio = await asksToKeepAudio(response);
  return { outcome: response.status === 200 ? "stored" : "ignored", status: response.status, keepAudio };
}

export async function asksToKeepAudio(response: Pick<Response, "headers" | "body">): Promise<boolean> {
  try {
    const bytes = await readBodyBytes(response, COLMEIA_ANSWER_BYTES);
    if (bytes.byteLength === 0) return false;
    const answer: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof answer === "object" && answer !== null && !Array.isArray(answer) && (answer as Record<string, unknown>)[COLMEIA_KEEP_AUDIO_FIELD] === true;
  } catch {
    await response.body?.cancel().catch(() => undefined);
    return false;
  }
}

function stateOf(outcome: ColmeiaOutcome): Exclude<DeliveryState, "sending" | "queued"> {
  if (outcome === "stored" || outcome === "ignored") return "sent";
  return outcome;
}

export async function claimDelivery(db: Db, meetingId: string): Promise<boolean> {
  const claimed = await db.query(
    `INSERT INTO colmeia_deliveries (meeting_id, state, attempts) VALUES ($1, 'sending', 1)
     ON CONFLICT (meeting_id) DO UPDATE SET state = 'sending', attempts = colmeia_deliveries.attempts + 1, updated_at = now()
     WHERE colmeia_deliveries.attempts < $2
       AND (colmeia_deliveries.state IN ('failed', 'queued')
         OR (colmeia_deliveries.state = 'sending' AND colmeia_deliveries.updated_at < now() - make_interval(mins => $3)))
     RETURNING meeting_id`,
    [meetingId, COLMEIA_MAX_ATTEMPTS, COLMEIA_STALE_SENDING_MINUTES],
  );
  return (claimed.rowCount ?? 0) > 0;
}

export async function settleDelivery(db: Db, meetingId: string, state: Exclude<DeliveryState, "sending" | "queued">): Promise<void> {
  await db.query("UPDATE colmeia_deliveries SET state = $2, updated_at = now() WHERE meeting_id = $1 AND state = 'sending'", [meetingId, state]);
}

export async function recordAudioRequest(db: Db, meetingId: string): Promise<void> {
  const recorded = await db.query(
    "INSERT INTO colmeia_audio_requests (meeting_id) VALUES ($1) ON CONFLICT (meeting_id) DO NOTHING RETURNING meeting_id",
    [meetingId],
  );
  if ((recorded.rowCount ?? 0) > 0) logOutcome(meetingId, "audio requested");
}

export async function audioRequestOf(db: Db, meetingId: string): Promise<{ state: AudioRequestState; requestedAt: Date } | null> {
  const found = await db.query<{ state: AudioRequestState; requested_at: Date }>("SELECT state, requested_at FROM colmeia_audio_requests WHERE meeting_id = $1", [meetingId]);
  const row = found.rows[0];
  return row ? { state: row.state, requestedAt: row.requested_at } : null;
}

export async function deliveryOf(db: Db, meetingId: string): Promise<{ state: DeliveryState; attempts: number } | null> {
  const found = await db.query<{ state: DeliveryState; attempts: number }>("SELECT state, attempts FROM colmeia_deliveries WHERE meeting_id = $1", [meetingId]);
  return found.rows[0] ?? null;
}

function insideDomains(email: string, domains: string[]): boolean {
  if (domains.length === 0) return true;
  const domain = email.slice(email.lastIndexOf("@") + 1);
  return domains.includes(domain);
}

export async function participantEmails(pool: Pool, meetingId: string, ownerEmail: string, deps: ColmeiaDeps = {}): Promise<string[]> {
  const stored = await pool.query<{ email: string | null }>(
    `SELECT email FROM meeting_participants WHERE meeting_id = $1
     UNION
     SELECT COALESCE(u.email, ms.email) AS email FROM meeting_speakers ms LEFT JOIN users u ON u.id = ms.user_id WHERE ms.meeting_id = $1`,
    [meetingId],
  );
  const calendar = await (deps.attendees ?? meetingAttendees)(pool, meetingId).catch(() => [] as AgendaAttendee[]);
  const domains = allowedDomains(deps.env);
  const emails = new Set<string>();
  for (const raw of [ownerEmail, ...stored.rows.map((row) => row.email), ...calendar.map((attendee) => attendee.email)]) {
    const email = normalizeEmail(raw);
    if (email && insideDomains(email, domains)) emails.add(email);
  }
  return [...emails].slice(0, COLMEIA_MAX_PARTICIPANTS);
}

type MeetingFacts = { id: string; owner_id: string; owner_email: string; started_at: Date; seconds: number | null; capture_of: string | null; merged_into: string | null; deleted_at: Date | null };

async function meetingFacts(db: Db, meetingId: string): Promise<MeetingFacts | null> {
  const found = await db.query<MeetingFacts>(
    `SELECT m.id, m.owner_id, u.email AS owner_email, m.started_at, m.seconds, m.capture_of, m.merged_into, m.deleted_at
     FROM meetings m JOIN users u ON u.id = m.owner_id WHERE m.id = $1`,
    [meetingId],
  );
  return found.rows[0] ?? null;
}

function noteLink(meetingId: string, env?: Env): string | null {
  const base = configuredPublicUrl(env);
  return base ? `${base}/n/${meetingId}` : null;
}

function conversationOf(facts: MeetingFacts, participants: string[], transcript: string, env?: Env, lines?: ColmeiaLine[], title?: string, transcriptOf?: (count: number) => string): ColmeiaConversation {
  return {
    externalId: facts.id,
    startedAt: facts.started_at.toISOString(),
    minutes: facts.seconds === null ? null : Math.min(1440, Math.max(0, Math.round(facts.seconds / 60))),
    participants,
    link: noteLink(facts.id, env),
    transcript,
    ...(lines ? { lines, title: title ?? "" } : {}),
    ...(transcriptOf ? { transcriptOf } : {}),
  };
}

export async function speakerEmails(db: Db, meetingId: string, env?: Env): Promise<Map<string, string>> {
  const linked = await db.query<{ speaker: string; email: string }>(
    "SELECT ms.speaker, u.email FROM meeting_speakers ms JOIN users u ON u.id = ms.user_id WHERE ms.meeting_id = $1",
    [meetingId],
  );
  if (linked.rows.length === 0) return new Map();
  const cipher = await meetingCipher(db, meetingId);
  const domains = allowedDomains(env);
  const emails = new Map<string, string>();
  for (const row of linked.rows) {
    const email = normalizeEmail(row.email);
    if (email && insideDomains(email, domains)) emails.set(cipher.open(row.speaker), email);
  }
  return emails;
}

export function colmeiaLines(lines: TranscriptLine[], emails: Map<string, string>): ColmeiaLine[] {
  return lines.map((line) => {
    const email = line.source === "chat" ? undefined : emails.get(line.speaker);
    return { speaker: speakerLabel(line), ...(email ? { email } : {}), at: line.at, text: line.text };
  });
}

function logOutcome(meetingId: string, state: string, status: number | null = null, fields: string[] = []): void {
  console.log(`[aveia] colmeia ${meetingId}: ${state}${status === null ? "" : ` (${status})`}${fields.length > 0 ? ` fields=${fields.join(",")}` : ""}`);
}

async function deliver(
  pool: Pool,
  target: ColmeiaTarget,
  facts: MeetingFacts,
  participants: string[],
  transcript: string,
  deps: ColmeiaDeps,
  lines?: ColmeiaLine[],
  title?: string,
  transcriptOf?: (count: number) => string,
): Promise<Exclude<DeliveryState, "sending" | "queued">> {
  const result = await postConversation(target, conversationOf(facts, participants, transcript, deps.env, lines, title, transcriptOf), deps.fetcher);
  const state = stateOf(result.outcome);
  await settleDelivery(pool, facts.id, state);
  logOutcome(facts.id, state, result.status, result.fields);
  if (result.keepAudio) await recordAudioRequest(pool, facts.id);
  return state;
}

async function failQuietly(pool: Pool, meetingId: string, error: unknown): Promise<"failed"> {
  await settleDelivery(pool, meetingId, "failed").catch(() => undefined);
  logOutcome(meetingId, `failed with ${error instanceof Error ? error.name : "error"}`);
  return "failed";
}

export async function forwardMeetingTranscript(pool: Pool, meetingId: string, deps: ColmeiaDeps = {}): Promise<ForwardResult> {
  const target = colmeiaTarget(deps.env);
  if (!target) return "off";
  const facts = await meetingFacts(pool, meetingId);
  if (!facts || facts.deleted_at || facts.capture_of || facts.merged_into) return "not-forwarded";
  if (await isSealedMeeting(pool, meetingId)) return "sealed";
  if (!(await claimDelivery(pool, meetingId))) return "busy";
  try {
    const participants = await participantEmails(pool, meetingId, facts.owner_email, deps);
    if (participants.length < 2) {
      await settleDelivery(pool, meetingId, "skipped");
      logOutcome(meetingId, "skipped");
      return "skipped";
    }
    const lines = await listTranscriptLines(pool, meetingId);
    if (lines.length === 0) {
      await settleDelivery(pool, meetingId, "skipped");
      logOutcome(meetingId, "skipped");
      return "skipped";
    }
    const meeting = await loadMeetingWithoutAccessCheck(pool, meetingId);
    const emails = await speakerEmails(pool, meetingId, deps.env);
    const title = meeting?.title ?? "";
    return await deliver(pool, target, facts, participants, transcriptToPlainText(title, lines), deps, colmeiaLines(lines, emails), title);
  } catch (error) {
    return failQuietly(pool, meetingId, error);
  }
}

export function forwardMeetingTranscriptSoon(pool: Pool, meetingId: string, deps: ColmeiaDeps = {}): void {
  if (!colmeiaTarget(deps.env)) return;
  void forwardMeetingTranscript(pool, meetingId, deps).catch((error) => logOutcome(meetingId, `failed with ${error instanceof Error ? error.name : "error"}`));
}

export async function retryColmeiaDeliveries(pool: Pool, deps: ColmeiaDeps = {}): Promise<number> {
  if (!colmeiaTarget(deps.env)) return 0;
  const due = await pool.query<{ meeting_id: string }>(
    `SELECT d.meeting_id FROM colmeia_deliveries d
     WHERE d.attempts < $1
       AND ((d.state = 'failed' AND d.updated_at < now() - make_interval(mins => $2 * d.attempts))
         OR (d.state = 'sending' AND d.updated_at < now() - make_interval(mins => $3)))
       AND NOT EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = d.meeting_id)
       AND NOT EXISTS (SELECT 1 FROM web_sealed_parts w WHERE w.meeting_id = d.meeting_id)
     ORDER BY d.updated_at
     LIMIT 10`,
    [COLMEIA_MAX_ATTEMPTS, COLMEIA_RETRY_STEP_MINUTES, COLMEIA_STALE_SENDING_MINUTES],
  );
  await Promise.all(due.rows.map((row) => forwardMeetingTranscript(pool, row.meeting_id, deps).catch((error) => failQuietly(pool, row.meeting_id, error))));
  return due.rows.length;
}

export function resendBatchSize(env: Env = process.env): number {
  const wanted = Number.parseInt(colmeiaSetting(env, "COLMEIA_RESEND_BATCH")?.trim() ?? "", 10);
  if (!Number.isFinite(wanted) || wanted < 1) return COLMEIA_RESEND_BATCH;
  return Math.min(wanted, COLMEIA_RESEND_MAX_BATCH);
}

async function sendQueuedBatch(pool: Pool, deps: ColmeiaDeps): Promise<number> {
  const due = await pool.query<{ meeting_id: string }>(
    `SELECT d.meeting_id FROM colmeia_deliveries d
     WHERE d.state = 'queued'
       AND NOT EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = d.meeting_id)
       AND NOT EXISTS (SELECT 1 FROM web_sealed_parts w WHERE w.meeting_id = d.meeting_id)
     ORDER BY d.updated_at, d.meeting_id
     LIMIT $1`,
    [resendBatchSize(deps.env)],
  );
  for (const row of due.rows) {
    const result = await forwardMeetingTranscript(pool, row.meeting_id, deps).catch((error) => failQuietly(pool, row.meeting_id, error));
    if (result === "not-forwarded" || result === "sealed" || result === "busy") {
      const state = result === "busy" ? "failed" : "skipped";
      await pool.query("UPDATE colmeia_deliveries SET state = $2, updated_at = now() WHERE meeting_id = $1 AND state = 'queued'", [row.meeting_id, state]);
      logOutcome(row.meeting_id, state);
    }
  }
  return due.rows.length;
}

export async function sendQueuedColmeiaDeliveries(pool: Pool, deps: ColmeiaDeps = {}): Promise<number> {
  if (!colmeiaTarget(deps.env)) return 0;
  const client = await pool.connect();
  try {
    const lock = await client.query<{ locked: boolean }>("SELECT pg_try_advisory_lock(hashtext($1)) AS locked", [COLMEIA_RESEND_LOCK]);
    if (!lock.rows[0]?.locked) return 0;
    try {
      return await sendQueuedBatch(pool, deps);
    } finally {
      await client.query("SELECT pg_advisory_unlock(hashtext($1))", [COLMEIA_RESEND_LOCK]);
    }
  } finally {
    client.release();
  }
}

export async function pendingSealedForColmeia(pool: Pool, ownerId: string, deps: ColmeiaDeps = {}): Promise<string[]> {
  if (!colmeiaTarget(deps.env)) return [];
  const candidates = await pool.query<{ id: string }>(
    `SELECT m.id FROM meetings m
     WHERE m.owner_id = $1 AND m.deleted_at IS NULL AND m.capture_of IS NULL AND m.merged_into IS NULL AND m.state = 'ready'
       AND (m.ended_at > now() - make_interval(days => $2)
         OR EXISTS (SELECT 1 FROM colmeia_deliveries q WHERE q.meeting_id = m.id AND q.state = 'queued'))
       AND EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id)
       AND NOT EXISTS (
         SELECT 1 FROM colmeia_deliveries d WHERE d.meeting_id = m.id
           AND (d.state IN ('sent', 'skipped', 'rejected')
             OR d.attempts >= $3
             OR (d.state = 'sending' AND d.updated_at >= now() - make_interval(mins => $4))))
     ORDER BY m.ended_at DESC
     LIMIT $5`,
    [ownerId, COLMEIA_PENDING_DAYS, COLMEIA_MAX_ATTEMPTS, COLMEIA_STALE_SENDING_MINUTES, COLMEIA_PENDING_LIMIT],
  );
  const wanted: string[] = [];
  for (const candidate of candidates.rows) {
    const facts = await meetingFacts(pool, candidate.id);
    if (!facts) continue;
    const participants = await participantEmails(pool, candidate.id, facts.owner_email, deps);
    if (participants.length >= 2) {
      wanted.push(candidate.id);
      continue;
    }
    await pool.query(
      `INSERT INTO colmeia_deliveries (meeting_id, state) VALUES ($1, 'skipped')
       ON CONFLICT (meeting_id) DO UPDATE SET state = 'skipped', updated_at = now() WHERE colmeia_deliveries.state <> 'sent'`,
      [candidate.id],
    );
    logOutcome(candidate.id, "skipped");
  }
  return wanted;
}

export type SealedForwardStatus = "off" | "sending" | Exclude<DeliveryState, "sending" | "failed" | "queued"> | "gave-up";

export function parseAppLines(value: unknown): AppLine[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const lines: AppLine[] = [];
  for (const item of value.slice(0, COLMEIA_APP_LINES)) {
    if (typeof item !== "object" || item === null) continue;
    const { speaker, email, startMs, text } = item as Record<string, unknown>;
    if (typeof speaker !== "string" || typeof text !== "string" || typeof startMs !== "number" || !Number.isSafeInteger(startMs) || startMs < 0) continue;
    if (text.trim().length === 0) continue;
    lines.push({ speaker: speaker.trim().slice(0, APP_SPEAKER_CHARS), email: typeof email === "string" ? normalizeEmail(email) : null, startMs, text: text.trim() });
  }
  return lines.length > 0 ? lines : undefined;
}

function clockFromStart(startMs: number): string {
  const seconds = Math.floor(startMs / 1000);
  return `${String(Math.floor(seconds / 60)).padStart(2, "0")}:${String(seconds % 60).padStart(2, "0")}`;
}

export function appTranscriptOf(lines: AppLine[]): (count: number) => string {
  return (count) => lines.slice(0, count).map((line) => `${line.speaker} (${clockFromStart(line.startMs)})\n${line.text}`).join("\n\n");
}

async function knownCompanyEmails(db: Db, emails: string[], env?: Env): Promise<Set<string>> {
  const wanted = [...new Set(emails)];
  if (wanted.length === 0) return new Set();
  const found = await db.query<{ email: string }>("SELECT lower(email) AS email FROM users WHERE lower(email) = ANY($1::text[])", [wanted]);
  const domains = allowedDomains(env);
  return new Set(found.rows.map((row) => row.email).filter((email) => insideDomains(email, domains)));
}

export async function colmeiaLinesFromApp(db: Db, startedAt: Date, lines: AppLine[], env?: Env): Promise<ColmeiaLine[]> {
  const known = await knownCompanyEmails(db, lines.flatMap((line) => (line.email ? [line.email] : [])), env);
  return lines.map((line) => {
    const email = line.email && known.has(line.email) ? line.email : undefined;
    return { speaker: line.speaker, ...(email ? { email } : {}), at: new Date(startedAt.getTime() + line.startMs).toISOString(), text: line.text };
  });
}

export async function forwardSealedTranscript(
  pool: Pool,
  ownerId: string,
  meetingId: string,
  transcript: string,
  deps: ColmeiaDeps = {},
  appLines?: AppLine[],
): Promise<SealedForwardStatus> {
  const target = colmeiaTarget(deps.env);
  if (!target) return "off";
  const facts = await meetingFacts(pool, meetingId);
  if (!facts || facts.owner_id !== ownerId || facts.deleted_at || facts.merged_into) throw new HttpError(404, "not-found", "Não encontrei essa reunião.");
  if (!(await isSealedMeeting(pool, meetingId))) throw new HttpError(409, "not-sealed", "O servidor já envia a transcrição desta reunião.");
  if (!(await claimDelivery(pool, meetingId))) {
    const known = await deliveryOf(pool, meetingId);
    if (known && (known.state === "sent" || known.state === "skipped" || known.state === "rejected")) return known.state;
    if (known && known.state === "failed") return "gave-up";
    throw new HttpError(409, "colmeia-busy", "O envio desta reunião já está em andamento.");
  }
  try {
    const participants = await participantEmails(pool, meetingId, facts.owner_email, deps);
    if (participants.length < 2 || transcript.trim().length === 0) {
      await settleDelivery(pool, meetingId, "skipped");
      logOutcome(meetingId, "skipped");
      return "skipped";
    }
    const lines = appLines ? await colmeiaLinesFromApp(pool, facts.started_at, appLines, deps.env) : undefined;
    const transcriptOf = appLines ? appTranscriptOf(appLines) : undefined;
    void deliver(pool, target, facts, participants, transcript, deps, lines, undefined, transcriptOf).catch((error) => failQuietly(pool, meetingId, error));
    return "sending";
  } catch (error) {
    await failQuietly(pool, meetingId, error);
    throw new HttpError(503, "colmeia-failed", "Não consegui enviar a transcrição agora. O app tenta de novo depois.");
  }
}
