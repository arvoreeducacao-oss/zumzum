import { requireRecordingVersion } from "@/lib/app-version";
import { parseCaptionBatch } from "@/lib/captions";
import { endToEndFor, requireEndToEnd } from "@/lib/e2e-keys";
import { parseSealedFields, parseWraps, type MeetingSealUpdate } from "@/lib/e2e-meetings";
import { LIMITS, primaryPublicUrl } from "@/lib/config";
import { badRequest } from "@/lib/errors";
import { handleCaptionBatch } from "@/lib/ext-captions";
import { extRoute, json, readJsonBody } from "@/lib/http";
import { isMeetingId } from "@/lib/ids";
import { isCalendarEventId } from "@/lib/preparations";
import { summarizeInBackground } from "@/lib/route-helpers";

export const dynamic = "force-dynamic";

const SESSION_PATTERN = /^[A-Za-z0-9_-]{4,64}$/;
const SESSION_KEY_CHARS = 8;
const CLIENT_CLOCK_TRUST_MS = 10 * 60 * 1000;
const KEPT_AUDIO_TRUST_MS = 14 * 24 * 60 * 60 * 1000;

function segmentStartFrom(sentAt: unknown, now: Date): Date {
  if (typeof sentAt !== "number" || !Number.isSafeInteger(sentAt)) return now;
  return Math.abs(sentAt - now.getTime()) <= CLIENT_CLOCK_TRUST_MS ? new Date(sentAt) : now;
}

function recordedAtFrom(value: unknown, now: Date): Date | undefined {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) return undefined;
  const age = now.getTime() - value;
  if (age < -CLIENT_CLOCK_TRUST_MS || age > KEPT_AUDIO_TRUST_MS) return undefined;
  return new Date(Math.min(value, now.getTime()));
}

function sealedStartFrom(body: Record<string, unknown>, user: Parameters<typeof requireEndToEnd>[0]): MeetingSealUpdate | undefined {
  if (body.e2e === undefined || body.e2e === null) return undefined;
  requireEndToEnd(user);
  if (body.command !== "start") throw badRequest("A chave da reunião só vai no começo da gravação.", "e2e-only-on-start");
  if (typeof body.continueMeetingId === "string") throw badRequest("Uma reunião cifrada começa sempre nova.", "e2e-no-continue");
  const e2e = body.e2e as { fields?: unknown; wraps?: unknown };
  if (!e2e || typeof e2e !== "object") throw badRequest("Envie a chave da reunião como um objeto.", "invalid-e2e");
  return { fields: parseSealedFields(e2e.fields), wraps: parseWraps(e2e.wraps) };
}

export const POST = extRoute(async ({ request, user, pool }) => {
  const body = await readJsonBody(request, LIMITS.captionBatchBytes);
  if (body.command === "start") requireRecordingVersion(request);
  const session = typeof body.session === "string" ? body.session.trim() : "";
  if (!SESSION_PATTERN.test(session)) throw badRequest("Informe session com o identificador da gravação no app.");
  const sealedStart = sealedStartFrom(body, user);
  const now = new Date();
  const batch = { ...parseCaptionBatch(body, now.getTime()), tabKey: `app:${session}` };
  const response = await handleCaptionBatch(pool, user, batch, {
    now,
    baseUrl: primaryPublicUrl(request),
    source: "app",
    dropKeyPrefix: body.replaceCall === true ? `${session.slice(0, SESSION_KEY_CHARS)}-sys-` : undefined,
    continueMeetingId: typeof body.continueMeetingId === "string" && isMeetingId(body.continueMeetingId) ? body.continueMeetingId : undefined,
    calendarEventId: isCalendarEventId(body.calendarEventId) ? body.calendarEventId : undefined,
    segmentStart: segmentStartFrom(body.sentAt, now),
    recordedAt: recordedAtFrom(body.recordedAt, now),
    sealedStart,
    sealedOnly: endToEndFor(user),
    onStopped: (meetingId) => summarizeInBackground(pool, meetingId, user.name),
  });
  return json(response);
}, "app");
