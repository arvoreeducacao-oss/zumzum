import type { KMSClient } from "@aws-sdk/client-kms";
import { createHash, createHmac } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { allowedDomains, configuredPublicUrl } from "./config";
import type { Db } from "./db";
import { clockTime } from "./format";
import { isAllowedEmail } from "./identity";

type Env = Record<string, string | undefined>;

export type AwsCredentials = { accessKeyId: string; secretAccessKey: string; sessionToken?: string };

export type PhoneNoticeOptions = {
  env?: Env;
  fetcher?: typeof fetch;
  credentials?: () => Promise<AwsCredentials>;
  now?: Date;
  waitsMs?: readonly number[];
};

export const SUMMARY_READY_TITLE = "O resumo da reunião ficou pronto";
export const SUMMARY_READY_BODY = "Toque para ler no ZumZum.";
export const MEETING_SOON_TITLE = "Sua reunião vai começar";
export const SUMMARY_NOTICE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const SOON_CARD_AFTER_START_MS = 15 * 60 * 1000;
const CARD_TITLE_LIMIT = 120;

const SIGNING_REGION = "us-east-1";
const STS_HOST = `sts.${SIGNING_REGION}.amazonaws.com`;
const STS_QUERY = "Action=GetCallerIdentity&Version=2011-06-15";
const IDENTITY_HEADER = "x-ferrao-identity";
const BODY_HASH_HEADER = "x-ferrao-body-sha256";
const ATTEMPT_TIMEOUT_MS = 5_000;
const RETRY_WAITS_MS = [1_000, 3_000];

const sha256Hex = (value: string) => createHash("sha256").update(value).digest("hex");
const hmac = (key: string | Buffer, value: string) => createHmac("sha256", key).update(value).digest();
const errorName = (error: unknown) => (error instanceof Error ? error.name : "error");

export function phoneNoticeEndpoint(env: Env = process.env): string | null {
  const configured = env.AVEIA_PHONE_NOTICE_URL?.trim();
  return configured?.startsWith("https://") ? configured : null;
}

export function signedCallerIdentity(credentials: AwsCredentials, bodyHash: string, at: Date): string {
  const stamp = at.toISOString().replace(/[-:]|\.\d{3}/g, "");
  const day = stamp.slice(0, 8);
  const headers: [string, string][] = [
    ["host", STS_HOST],
    ["x-amz-date", stamp],
    ...(credentials.sessionToken ? [["x-amz-security-token", credentials.sessionToken] as [string, string]] : []),
    [BODY_HASH_HEADER, bodyHash],
  ];
  headers.sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  const names = headers.map(([name]) => name).join(";");
  const canonical = ["POST", "/", STS_QUERY, ...headers.map(([name, value]) => `${name}:${value}`), "", names, sha256Hex("")].join("\n");
  const scope = `${day}/${SIGNING_REGION}/sts/aws4_request`;
  const signingKey = [SIGNING_REGION, "sts", "aws4_request"].reduce<Buffer>((key, part) => hmac(key, part), hmac(`AWS4${credentials.secretAccessKey}`, day));
  const signature = hmac(signingKey, ["AWS4-HMAC-SHA256", stamp, scope, sha256Hex(canonical)].join("\n")).toString("hex");
  const authorization = `AWS4-HMAC-SHA256 Credential=${credentials.accessKeyId}/${scope}, SignedHeaders=${names}, Signature=${signature}`;
  return encodeURIComponent(
    JSON.stringify({
      url: `https://${STS_HOST}?${STS_QUERY}`,
      method: "POST",
      headers: [...headers, ["Authorization", authorization]].map(([key, value]) => ({ key, value })),
    }),
  );
}

let credentialsClient: KMSClient | undefined;

async function taskCredentials(): Promise<AwsCredentials> {
  const { KMSClient } = await import("@aws-sdk/client-kms");
  credentialsClient ??= new KMSClient({ region: SIGNING_REGION });
  return credentialsClient.config.credentials();
}

async function deliver(endpoint: string, body: string, options: PhoneNoticeOptions): Promise<boolean> {
  const fetcher = options.fetcher ?? fetch;
  const credentials = options.credentials ?? taskCredentials;
  const waits = options.waitsMs ?? RETRY_WAITS_MS;
  let outcome = "error";
  for (let attempt = 0; attempt <= waits.length; attempt += 1) {
    if (attempt > 0) await sleep(waits[attempt - 1]);
    try {
      const identity = signedCallerIdentity(await credentials(), sha256Hex(body), new Date());
      const response = await fetcher(endpoint, {
        method: "POST",
        headers: { "content-type": "application/json", [IDENTITY_HEADER]: identity },
        body,
        redirect: "error",
        signal: AbortSignal.timeout(ATTEMPT_TIMEOUT_MS),
      });
      if (response.ok) return true;
      outcome = `status ${response.status}`;
      if (response.status < 500) break;
    } catch (error) {
      outcome = errorName(error);
    }
  }
  console.error(`[aveia] phone notice was not delivered: ${outcome}`);
  return false;
}

async function recentMeetingOwner(db: Db, meetingId: string, env: Env, now: Date): Promise<string | null> {
  const found = await db.query<{ email: string }>(
    `SELECT u.email FROM meetings m JOIN users u ON u.id = m.owner_id
      WHERE m.id = $1 AND m.deleted_at IS NULL AND m.ended_at >= $2`,
    [meetingId, new Date(now.getTime() - SUMMARY_NOTICE_MAX_AGE_MS)],
  );
  const email = found.rows[0]?.email;
  return email && isAllowedEmail(email, allowedDomains(env)) ? email.toLowerCase() : null;
}

async function sendSummaryReady(db: Db, meetingId: string, options: PhoneNoticeOptions): Promise<void> {
  const env = options.env ?? process.env;
  const endpoint = phoneNoticeEndpoint(env);
  const publicUrl = configuredPublicUrl(env);
  if (!endpoint || !publicUrl) return;
  const email = await recentMeetingOwner(db, meetingId, env, options.now ?? new Date());
  if (!email) return;
  const notice = { id: `summary:${meetingId}`, to: [email], title: SUMMARY_READY_TITLE, body: SUMMARY_READY_BODY, url: `${publicUrl}/n/${meetingId}` };
  await deliver(endpoint, JSON.stringify(notice), options);
}

export function announceSummaryReady(db: Db, meetingId: string, options: PhoneNoticeOptions = {}): Promise<void> {
  return sendSummaryReady(db, meetingId, options).catch((error) => console.error(`[aveia] phone notice failed with ${errorName(error)}`));
}

export async function awaitsFirstSummary(db: Db, meetingId: string, env: Env = process.env): Promise<boolean> {
  if (!phoneNoticeEndpoint(env)) return false;
  try {
    const written = await db.query(
      `SELECT 1 FROM notes WHERE meeting_id = $1 AND generated IS NOT NULL
       UNION ALL
       SELECT 1 FROM meeting_e2e WHERE meeting_id = $1 AND sealed_fields ? 'summary'
       LIMIT 1`,
      [meetingId],
    );
    return written.rows.length === 0;
  } catch (error) {
    console.error(`[aveia] phone notice failed with ${errorName(error)}`);
    return false;
  }
}

export type SoonMeeting = { id: string; title: string; startsAt: string; endsAt: string };

function soonCard({ title: name, startsAt, endsAt }: SoonMeeting) {
  const title = name.trim().slice(0, CARD_TITLE_LIMIT);
  const start = Date.parse(startsAt);
  const end = Date.parse(endsAt);
  if (!title || !(end > start)) return null;
  return {
    title,
    startsAt: new Date(start).toISOString(),
    endsAt: new Date(end).toISOString(),
    until: new Date(Math.min(end, start + SOON_CARD_AFTER_START_MS)).toISOString(),
  };
}

export async function announceMeetingSoon(email: string, meeting: SoonMeeting, options: PhoneNoticeOptions = {}): Promise<boolean> {
  const env = options.env ?? process.env;
  const endpoint = phoneNoticeEndpoint(env);
  const publicUrl = configuredPublicUrl(env);
  if (!endpoint || !publicUrl) return false;
  const card = soonCard(meeting);
  const notice = {
    id: `soon:${sha256Hex(`${meeting.id}\n${meeting.startsAt}`)}`,
    to: [email.toLowerCase()],
    title: MEETING_SOON_TITLE,
    body: `Começa às ${clockTime(meeting.startsAt)}. Toque para abrir no ZumZum.`,
    url: `${publicUrl}/agenda/${encodeURIComponent(meeting.id)}`,
    ...(card ? { card } : {}),
  };
  return deliver(endpoint, JSON.stringify(notice), options);
}
