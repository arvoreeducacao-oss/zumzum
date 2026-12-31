import { DeleteObjectsCommand, GetObjectCommand, ListObjectsV2Command, NoSuchKey, PutObjectCommand, S3Client } from "@aws-sdk/client-s3";
import { mkdir, readdir, readFile, rm, stat, unlink, writeFile } from "node:fs/promises";
import path from "node:path";
import type { Pool } from "pg";
import { CHANNEL_KEY_BYTES, channelFingerprint, type ChannelKey } from "./channel-seal";
import type { Db } from "./db";
import { COLMEIA_SOURCE, colmeiaTarget } from "./colmeia";
import { readBodyBytes } from "./http";
import { withJobLock } from "./job-lock";
import { colmeiaSetting } from "./colmeia-settings";

type Env = Record<string, string | undefined>;

export const COLMEIA_AUDIO_HOURS = 72;
export const COLMEIA_AUDIO_MAX_ATTEMPTS = 8;
export const COLMEIA_AUDIO_RETRY_STEP_MINUTES = 10;
export const COLMEIA_AUDIO_BATCH = 3;
export const COLMEIA_AUDIO_PURGE_EVERY_MS = 5 * 60 * 1000;
export const COLMEIA_AUDIO_USER_AGENT = "zumzum-audio/1";
export const COLMEIA_CHANNEL_KEY_CACHE_MS = 10 * 60 * 1000;
export const COLMEIA_APP_AUDIO_OWNER_BYTES = 1024 * 1024 * 1024;
const COLMEIA_AUDIO_LOCK = "enxame-audio";
const CALL_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 300_000;
const ANSWER_BYTES = 64 * 1024;
const FINGERPRINT_PATTERN = /^[0-9a-f]{4}(-[0-9a-f]{4}){4}$/;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const PUBLIC_KEY_PATTERN = /^[A-Za-z0-9_-]{43}$/;

export type ColmeiaAudioSettings = {
  vaultUrl: string;
  token: string;
  fingerprint: string;
  accessClientId: string | null;
  accessClientSecret: string | null;
  bucket: string | null;
};

export type ChannelKeyView = { keyId: string; publicKey: string; fingerprint: string };

export type KeptFile = {
  meetingId: string;
  audioId: string;
  keyId: string;
  envelope: string;
  mime: string;
  bytes: number;
  sha256: string;
  ciphertext: Uint8Array;
};

export type ColmeiaAudioDeps = { env?: Env; fetcher?: typeof fetch; now?: Date };

function vaultBase(raw: string): string | null {
  try {
    const url = new URL(raw);
    if (url.username || url.password || url.search || url.hash) return null;
    const local = url.protocol === "http:" && (url.hostname === "localhost" || url.hostname === "127.0.0.1");
    if (url.protocol !== "https:" && !local) return null;
    return url.toString().replace(/\/+$/, "");
  } catch {
    return null;
  }
}

export function colmeiaAudioSettings(env: Env = process.env): ColmeiaAudioSettings | null {
  if (colmeiaSetting(env, "AVEIA_COLMEIA_AUDIO")?.trim().toLowerCase() !== "on") return null;
  const target = colmeiaTarget(env);
  if (!target) return null;
  const vaultUrl = vaultBase(colmeiaSetting(env, "COLMEIA_VAULT_URL")?.trim() ?? "");
  const fingerprint = colmeiaSetting(env, "COLMEIA_VAULT_FINGERPRINT")?.trim().toLowerCase() ?? "";
  const bucket = colmeiaSetting(env, "COLMEIA_AUDIO_BUCKET")?.trim() || null;
  if (!vaultUrl || !FINGERPRINT_PATTERN.test(fingerprint)) return null;
  if (!bucket && env.NODE_ENV === "production") return null;
  return { vaultUrl, token: target.token, fingerprint, accessClientId: target.accessClientId, accessClientSecret: target.accessClientSecret, bucket };
}

function vaultHeaders(settings: ColmeiaAudioSettings, json: boolean): Record<string, string> {
  const headers: Record<string, string> = { authorization: `Bearer ${settings.token}`, "user-agent": COLMEIA_AUDIO_USER_AGENT, accept: "application/json" };
  if (json) headers["content-type"] = "application/json";
  if (settings.accessClientId && settings.accessClientSecret) {
    headers["cf-access-client-id"] = settings.accessClientId;
    headers["cf-access-client-secret"] = settings.accessClientSecret;
  }
  return headers;
}

async function answerOf(response: Response): Promise<Record<string, unknown>> {
  try {
    const bytes = await readBodyBytes(response, ANSWER_BYTES);
    if (bytes.byteLength === 0) return {};
    const parsed: unknown = JSON.parse(new TextDecoder().decode(bytes));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? (parsed as Record<string, unknown>) : {};
  } catch {
    await response.body?.cancel().catch(() => undefined);
    return {};
  }
}

function logAudio(meetingId: string, state: string): void {
  console.log(`[aveia] colmeia audio ${meetingId}: ${state}`);
}

type KeyHolder = typeof globalThis & { aveiaColmeiaChannelKey?: { key: ChannelKey & { fingerprint: string }; url: string; at: number } };

export function forgetChannelKey(): void {
  delete (globalThis as KeyHolder).aveiaColmeiaChannelKey;
}

export async function channelKey(settings: ColmeiaAudioSettings, deps: ColmeiaAudioDeps = {}): Promise<(ChannelKey & { fingerprint: string }) | null> {
  const holder = globalThis as KeyHolder;
  const now = (deps.now ?? new Date()).getTime();
  const cached = holder.aveiaColmeiaChannelKey;
  if (cached && cached.url === settings.vaultUrl && now - cached.at < COLMEIA_CHANNEL_KEY_CACHE_MS && cached.key.fingerprint === settings.fingerprint) return cached.key;
  let response: Response;
  try {
    response = await (deps.fetcher ?? fetch)(`${settings.vaultUrl}/key`, { method: "GET", headers: vaultHeaders(settings, false), redirect: "manual", signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  } catch (error) {
    logAudio("key", `not read (${error instanceof Error ? error.name : "error"})`);
    return null;
  }
  const answer = await answerOf(response);
  if (response.status !== 200) {
    logAudio("key", `not read (${response.status}${typeof answer.error === "string" ? ` ${answer.error.slice(0, 40)}` : ""})`);
    return null;
  }
  const keyId = typeof answer.keyId === "string" ? answer.keyId : "";
  const publicKey = typeof answer.publicKey === "string" ? answer.publicKey : "";
  if (!UUID_PATTERN.test(keyId) || !PUBLIC_KEY_PATTERN.test(publicKey)) {
    logAudio("key", "malformed answer");
    return null;
  }
  const raw = new Uint8Array(Buffer.from(publicKey, "base64url"));
  if (raw.byteLength !== CHANNEL_KEY_BYTES) {
    logAudio("key", "malformed answer");
    return null;
  }
  const fingerprint = channelFingerprint(raw);
  if (fingerprint !== settings.fingerprint) {
    console.error(`[aveia] colmeia audio key: the channel key fingerprint changed to ${fingerprint}, audio stays off until a person checks it`);
    return null;
  }
  const key = { keyId, publicKey: raw, fingerprint };
  holder.aveiaColmeiaChannelKey = { key, url: settings.vaultUrl, at: now };
  return key;
}

export async function colmeiaChannelKeyView(deps: ColmeiaAudioDeps = {}): Promise<ChannelKeyView | null> {
  const settings = colmeiaAudioSettings(deps.env);
  if (!settings) return null;
  const key = await channelKey(settings, deps);
  return key ? { keyId: key.keyId, publicKey: Buffer.from(key.publicKey).toString("base64url"), fingerprint: key.fingerprint } : null;
}

export function colmeiaAudioDirectory(dataDir: string): string {
  return path.join(dataDir, "enxame-audio");
}

const S3_PREFIX = "s3://";
const S3_DELETE_BATCH = 1000;

type S3Like = { send(command: unknown): Promise<unknown> };
type GlobalWithS3 = typeof globalThis & { aveiaColmeiaAudioS3?: S3Like };

function s3Client(): S3Like {
  const holder = globalThis as GlobalWithS3;
  holder.aveiaColmeiaAudioS3 ??= new S3Client({});
  return holder.aveiaColmeiaAudioS3;
}

function fileLocation(settings: ColmeiaAudioSettings, dataDir: string, meetingId: string, audioId: string): string {
  const key = `enxame-audio/${meetingId}/${audioId}.bin`;
  return settings.bucket ? `${S3_PREFIX}${settings.bucket}/${key}` : path.join(dataDir, key);
}

function s3Address(location: string): { bucket: string; key: string } | null {
  if (!location.startsWith(S3_PREFIX)) return null;
  const rest = location.slice(S3_PREFIX.length);
  const slash = rest.indexOf("/");
  return slash > 0 ? { bucket: rest.slice(0, slash), key: rest.slice(slash + 1) } : null;
}

async function writeObject(location: string, bytes: Uint8Array): Promise<void> {
  const address = s3Address(location);
  if (address) {
    await s3Client().send(new PutObjectCommand({ Bucket: address.bucket, Key: address.key, Body: bytes, ContentType: "application/octet-stream" }));
    return;
  }
  await mkdir(path.dirname(location), { recursive: true });
  await writeFile(location, bytes);
}

async function readObject(location: string): Promise<Uint8Array | null> {
  const address = s3Address(location);
  if (!address) return readFile(location).catch((error: NodeJS.ErrnoException) => (error.code === "ENOENT" ? null : Promise.reject(error)));
  try {
    const found = (await s3Client().send(new GetObjectCommand({ Bucket: address.bucket, Key: address.key }))) as { Body?: { transformToByteArray(): Promise<Uint8Array> } };
    return found.Body ? await found.Body.transformToByteArray() : null;
  } catch (error) {
    if (error instanceof NoSuchKey || (error as { name?: string }).name === "NoSuchKey") return null;
    throw error;
  }
}

async function removeObjects(locations: string[]): Promise<void> {
  const byBucket = new Map<string, string[]>();
  const files: string[] = [];
  for (const location of locations) {
    const address = s3Address(location);
    if (!address) files.push(location);
    else byBucket.set(address.bucket, [...(byBucket.get(address.bucket) ?? []), address.key]);
  }
  await Promise.all(files.map((filePath) => unlink(filePath).catch(() => undefined)));
  for (const [bucket, keys] of byBucket) {
    for (let start = 0; start < keys.length; start += S3_DELETE_BATCH) {
      const batch = keys.slice(start, start + S3_DELETE_BATCH).map((key) => ({ Key: key }));
      const answer = (await s3Client()
        .send(new DeleteObjectsCommand({ Bucket: bucket, Delete: { Objects: batch, Quiet: true } }))
        .catch((error) => ({ Errors: batch, failure: error instanceof Error ? error.name : "error" }))) as { Errors?: unknown[]; failure?: string };
      const failed = answer.Errors?.length ?? 0;
      if (failed > 0) logAudio("bucket", `${failed} deletes failed${answer.failure ? ` with ${answer.failure}` : ""}, the next sweep tries again`);
    }
  }
}

async function ownerHasRoom(pool: Db, meetingId: string, bytes: number): Promise<boolean> {
  const found = await pool.query<{ owner_bytes: string }>(
    `SELECT coalesce(sum(f.bytes), 0) AS owner_bytes
     FROM colmeia_audio_files f JOIN meetings m ON m.id = f.meeting_id
     WHERE m.owner_id = (SELECT owner_id FROM meetings WHERE id = $1)`,
    [meetingId],
  );
  return Number(found.rows[0]?.owner_bytes ?? 0) + bytes <= COLMEIA_APP_AUDIO_OWNER_BYTES;
}

export type KeepOutcome = "kept" | "duplicate" | "full" | "taken";

async function keepFile(pool: Db, settings: ColmeiaAudioSettings, file: KeptFile, dataDir: string, receivedAt: string): Promise<KeepOutcome> {
  const known = await pool.query<{ meeting_id: string; audio_id: string }>("SELECT meeting_id, audio_id FROM colmeia_audio_files WHERE meeting_id = $1 OR audio_id = $2", [file.meetingId, file.audioId]);
  if (known.rows.some((row) => row.meeting_id === file.meetingId)) return "duplicate";
  if (known.rows.length > 0) return "taken";
  if (!(await ownerHasRoom(pool, file.meetingId, file.bytes))) return "full";
  const location = fileLocation(settings, dataDir, file.meetingId, file.audioId);
  const claimed = await pool.query(
    `INSERT INTO colmeia_audio_files (meeting_id, audio_id, key_id, envelope, mime, bytes, sha256, file_path, received_at)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)
     ON CONFLICT DO NOTHING
     RETURNING meeting_id`,
    [file.meetingId, file.audioId, file.keyId, file.envelope, file.mime, file.bytes, file.sha256, location, receivedAt],
  );
  if ((claimed.rowCount ?? 0) === 0) return "duplicate";
  try {
    await writeObject(location, file.ciphertext);
  } catch (error) {
    await pool.query("DELETE FROM colmeia_audio_files WHERE meeting_id = $1", [file.meetingId]);
    throw error;
  }
  return "kept";
}

export async function keepAppSealedAudio(pool: Pool, file: KeptFile, dataDir: string, deps: ColmeiaAudioDeps = {}): Promise<KeepOutcome | null> {
  const settings = colmeiaAudioSettings(deps.env);
  if (!settings) return null;
  const lock = await pool.connect();
  try {
    await lock.query("SELECT pg_advisory_lock(hashtext('colmeia-audio:app:' || owner_id)) FROM meetings WHERE id = $1", [file.meetingId]);
    try {
      return await keepFile(lock, settings, file, dataDir, (deps.now ?? new Date()).toISOString());
    } finally {
      await lock.query("SELECT pg_advisory_unlock(hashtext('colmeia-audio:app:' || owner_id)) FROM meetings WHERE id = $1", [file.meetingId]);
    }
  } finally {
    lock.release();
  }
}

type FileRow = { meeting_id: string; audio_id: string; key_id: string; envelope: string; mime: string; bytes: number; sha256: string; file_path: string };

type Delivery = "sent" | "gone" | "failed";

const GONE_ON_START = new Set(["not_kept", "unknown_meeting", "wrong_key", "audio_id_taken", "invalid_input", "too_small", "too_large"]);

function uploadTarget(answer: Record<string, unknown>): { url: string; headers: Record<string, string> } | null {
  const upload = answer.upload as { method?: unknown; url?: unknown; headers?: unknown } | undefined;
  if (!upload || upload.method !== "PUT" || typeof upload.url !== "string") return null;
  try {
    if (new URL(upload.url).protocol !== "https:") return null;
  } catch {
    return null;
  }
  const headers: Record<string, string> = {};
  if (typeof upload.headers === "object" && upload.headers !== null) {
    for (const [name, value] of Object.entries(upload.headers as Record<string, unknown>)) {
      const lower = name.toLowerCase();
      if (typeof value === "string" && lower !== "content-length" && lower !== "host") headers[lower] = value;
    }
  }
  return { url: upload.url, headers };
}

async function deliverFile(settings: ColmeiaAudioSettings, row: FileRow, ciphertext: Uint8Array, fetcher: typeof fetch): Promise<Delivery> {
  const started = await fetcher(`${settings.vaultUrl}/uploads`, {
    method: "POST",
    headers: vaultHeaders(settings, true),
    body: JSON.stringify({ source: COLMEIA_SOURCE, externalId: row.meeting_id, audioId: row.audio_id, keyId: row.key_id, envelope: row.envelope, byteSize: row.bytes, sha256: row.sha256, contentType: row.mime }),
    redirect: "manual",
    signal: AbortSignal.timeout(CALL_TIMEOUT_MS),
  });
  const startAnswer = await answerOf(started);
  const startError = typeof startAnswer.error === "string" ? startAnswer.error : "";
  if (started.status === 409 && startError === "already_uploaded") return "sent";
  if (startError === "wrong_key") forgetChannelKey();
  if (GONE_ON_START.has(startError)) {
    logAudio(row.meeting_id, `refused by the vault (${startError})`);
    return "gone";
  }
  if (started.status !== 201) {
    logAudio(row.meeting_id, `vault start answered ${started.status}${startError ? ` ${startError.slice(0, 40)}` : ""}`);
    return "failed";
  }
  const target = uploadTarget(startAnswer);
  if (!target) {
    logAudio(row.meeting_id, "vault start gave no upload address");
    return "failed";
  }
  const put = await fetcher(target.url, { method: "PUT", headers: { "content-type": "application/octet-stream", ...target.headers }, body: Buffer.from(ciphertext), redirect: "manual", signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS) });
  await put.body?.cancel().catch(() => undefined);
  if (put.status < 200 || put.status >= 300) {
    logAudio(row.meeting_id, `upload answered ${put.status}`);
    return "failed";
  }
  const completed = await fetcher(`${settings.vaultUrl}/uploads/${row.audio_id}/complete`, { method: "POST", headers: vaultHeaders(settings, true), body: "{}", redirect: "manual", signal: AbortSignal.timeout(CALL_TIMEOUT_MS) });
  const completeAnswer = await answerOf(completed);
  if (completed.status === 200 && completeAnswer.status === "ready") return "sent";
  logAudio(row.meeting_id, `vault complete answered ${completed.status}${typeof completeAnswer.error === "string" ? ` ${completeAnswer.error.slice(0, 40)}` : ""}`);
  return "failed";
}

async function claimRequest(pool: Pool, meetingId: string): Promise<boolean> {
  const claimed = await pool.query(
    `UPDATE colmeia_audio_requests SET state = 'sending', attempts = attempts + 1, updated_at = now()
     WHERE meeting_id = $1 AND state <> 'sending' RETURNING meeting_id`,
    [meetingId],
  );
  return (claimed.rowCount ?? 0) > 0;
}

async function settleRequest(pool: Pool, meetingId: string, state: Delivery): Promise<void> {
  await pool.query(
    "UPDATE colmeia_audio_requests SET state = $2, attempts = CASE WHEN $2 = 'failed' THEN attempts ELSE 0 END, updated_at = now() WHERE meeting_id = $1",
    [meetingId, state],
  );
  logAudio(meetingId, state);
}

async function dropFile(pool: Pool, row: Pick<FileRow, "meeting_id" | "file_path">): Promise<void> {
  await pool.query("DELETE FROM colmeia_audio_files WHERE meeting_id = $1", [row.meeting_id]);
  await removeObjects([row.file_path]);
}

async function sendRequest(pool: Pool, settings: ColmeiaAudioSettings, meetingId: string, fetcher: typeof fetch): Promise<void> {
  const found = await pool.query<FileRow>(
    "SELECT meeting_id, audio_id::text AS audio_id, key_id::text AS key_id, envelope, mime, bytes, sha256, file_path FROM colmeia_audio_files WHERE meeting_id = $1 AND sent_at IS NULL",
    [meetingId],
  );
  const row = found.rows[0];
  if (!row) {
    await settleRequest(pool, meetingId, "gone");
    return;
  }
  const ciphertext = await readObject(row.file_path);
  if (!ciphertext) {
    await dropFile(pool, row);
    await settleRequest(pool, meetingId, "gone");
    return;
  }
  const delivery = await deliverFile(settings, row, ciphertext, fetcher).catch((error) => {
    logAudio(meetingId, `vault call failed with ${error instanceof Error ? error.name : "error"}`);
    return "failed" as const;
  });
  if (delivery === "sent") {
    await pool.query("UPDATE colmeia_audio_files SET sent_at = now() WHERE meeting_id = $1", [meetingId]);
    await removeObjects([row.file_path]);
  }
  if (delivery === "gone") await dropFile(pool, row);
  await settleRequest(pool, meetingId, delivery);
}

async function dueRequests(pool: Pool): Promise<string[]> {
  const due = await pool.query<{ meeting_id: string }>(
    `SELECT r.meeting_id FROM colmeia_audio_requests r
     JOIN colmeia_audio_files f ON f.meeting_id = r.meeting_id AND f.sent_at IS NULL
     WHERE r.attempts < $1
       AND (r.state = 'requested'
         OR (r.state = 'failed' AND r.updated_at < now() - make_interval(mins => $2 * r.attempts))
         OR (r.state = 'sending' AND r.updated_at < now() - make_interval(mins => $2)))
     ORDER BY r.updated_at
     LIMIT $3`,
    [COLMEIA_AUDIO_MAX_ATTEMPTS, COLMEIA_AUDIO_RETRY_STEP_MINUTES, COLMEIA_AUDIO_BATCH],
  );
  return due.rows.map((row) => row.meeting_id);
}

export async function sendRequestedColmeiaAudio(pool: Pool, deps: ColmeiaAudioDeps = {}): Promise<number> {
  const settings = colmeiaAudioSettings(deps.env);
  if (!settings) return 0;
  const sent = await withJobLock(pool, `${COLMEIA_AUDIO_LOCK}:send`, async () => {
    const due = await dueRequests(pool);
    for (const meetingId of due) {
      if (!(await claimRequest(pool, meetingId))) continue;
      await sendRequest(pool, settings, meetingId, deps.fetcher ?? fetch).catch(async (error) => {
        await settleRequest(pool, meetingId, "failed").catch(() => undefined);
        logAudio(meetingId, `failed with ${error instanceof Error ? error.name : "error"}`);
      });
    }
    return due.length;
  });
  return sent ?? 0;
}

async function removeStaleFiles(dataDir: string, before: number): Promise<void> {
  const root = colmeiaAudioDirectory(dataDir);
  const meetings = await readdir(root).catch(() => [] as string[]);
  for (const meeting of meetings) {
    const folder = path.join(root, meeting);
    const files = await readdir(folder).catch(() => [] as string[]);
    for (const file of files) {
      const filePath = path.join(folder, file);
      const info = await stat(filePath).catch(() => null);
      if (info && info.mtimeMs < before) await unlink(filePath).catch(() => undefined);
    }
    if ((await readdir(folder).catch(() => ["keep"])).length === 0) await rm(folder, { recursive: true, force: true });
  }
}

async function removeStaleObjects(bucket: string, before: number): Promise<void> {
  let token: string | undefined;
  do {
    const page = (await s3Client().send(new ListObjectsV2Command({ Bucket: bucket, Prefix: "enxame-audio/", ContinuationToken: token }))) as {
      Contents?: { Key?: string; LastModified?: Date }[];
      NextContinuationToken?: string;
    };
    const stale = (page.Contents ?? []).filter((item) => item.Key && item.LastModified && item.LastModified.getTime() < before).map((item) => `${S3_PREFIX}${bucket}/${item.Key}`);
    await removeObjects(stale);
    token = page.NextContinuationToken;
  } while (token);
}

export async function purgeColmeiaAudio(pool: Pool, dataDir: string, deps: ColmeiaAudioDeps = {}): Promise<number> {
  const now = deps.now ?? new Date();
  const purged = await withJobLock(pool, `${COLMEIA_AUDIO_LOCK}:purge`, async () => {
    const doomed = await pool.query<{ file_path: string }>(
      `DELETE FROM colmeia_audio_files f
       USING meetings m
       WHERE m.id = f.meeting_id
         AND (f.received_at < $1::timestamptz - make_interval(hours => $2)
           OR f.sent_at IS NOT NULL
           OR m.deleted_at IS NOT NULL
           OR EXISTS (SELECT 1 FROM colmeia_deliveries d WHERE d.meeting_id = f.meeting_id AND d.state IN ('skipped', 'rejected')))
       RETURNING f.file_path`,
      [now, COLMEIA_AUDIO_HOURS],
    );
    const retired = await pool.query<{ file_path: string }>("DELETE FROM colmeia_audio_parts RETURNING file_path");
    await removeObjects([...doomed.rows, ...retired.rows].map((row) => row.file_path));
    await pool.query(
      `UPDATE colmeia_audio_requests r SET state = 'gone', updated_at = now()
       WHERE r.state IN ('requested', 'failed') AND NOT EXISTS (SELECT 1 FROM colmeia_audio_files f WHERE f.meeting_id = r.meeting_id)
         AND r.requested_at < $1::timestamptz - make_interval(hours => $2)`,
      [now, COLMEIA_AUDIO_HOURS],
    );
    const before = now.getTime() - COLMEIA_AUDIO_HOURS * 3600 * 1000;
    await removeStaleFiles(dataDir, before);
    const bucket = colmeiaAudioSettings(deps.env)?.bucket;
    if (bucket) await removeStaleObjects(bucket, before).catch((error) => logAudio("bucket", `sweep failed with ${error instanceof Error ? error.name : "error"}`));
    return doomed.rows.length;
  });
  return purged ?? 0;
}

type GlobalWithPurge = typeof globalThis & { aveiaColmeiaAudioPurgedAt?: number };

export async function purgeColmeiaAudioNow(pool: Pool, dataDir: string, now: number = Date.now()): Promise<number> {
  const holder = globalThis as GlobalWithPurge;
  if (holder.aveiaColmeiaAudioPurgedAt !== undefined && now - holder.aveiaColmeiaAudioPurgedAt < COLMEIA_AUDIO_PURGE_EVERY_MS) return 0;
  holder.aveiaColmeiaAudioPurgedAt = now;
  return purgeColmeiaAudio(pool, dataDir, { now: new Date(now) });
}

