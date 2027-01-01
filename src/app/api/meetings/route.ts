import { LIMITS } from "@/lib/config";
import { withTransaction } from "@/lib/db";
import { requireEndToEnd } from "@/lib/e2e-keys";
import { parseWraps, sealMeetingIn, type MeetingSealUpdate } from "@/lib/e2e-meetings";
import { badRequest } from "@/lib/errors";
import { appRoute, isUuid, json, readJsonBody } from "@/lib/http";
import { createMeeting, isActiveFolderMember, type AudioSource } from "@/lib/meetings";
import { rememberInviteesLater } from "@/lib/meeting-invitees";
import { momentWithin, OLDEST_START_MS } from "@/lib/recording-times";
import { attachPreparation, isCalendarEventId } from "@/lib/preparations";
import { refuseOpenRecording } from "@/lib/sealed-guard";
import type { User } from "@/lib/users";

export const dynamic = "force-dynamic";

const DEFAULT_TITLE = "Nova gravação";

function sealedStartFrom(body: Record<string, unknown>, user: User): MeetingSealUpdate | undefined {
  if (body.e2e === undefined || body.e2e === null) return undefined;
  requireEndToEnd(user);
  const e2e = body.e2e as { fields?: unknown; wraps?: unknown };
  if (!e2e || typeof e2e !== "object" || Array.isArray(e2e)) throw badRequest("Envie a chave da reunião como um objeto.", "invalid-e2e");
  if (e2e.fields !== undefined && (typeof e2e.fields !== "object" || e2e.fields === null || Object.keys(e2e.fields).length > 0)) {
    throw badRequest("A gravação no navegador começa sem campos cifrados.", "invalid-e2e");
  }
  return { fields: {}, wraps: parseWraps(e2e.wraps) };
}

export const POST = appRoute(async ({ request, user, pool }) => {
  const body = await readJsonBody(request);
  const sealed = sealedStartFrom(body, user);
  if (!sealed) refuseOpenRecording(user);
  const requested = Array.isArray(body.sources) ? body.sources : [];
  const audioSources = (["mic", "tab"] as AudioSource[]).filter((source) => requested.includes(source));
  let onEndFolderId: string | null = null;
  if (isUuid(body.onEndFolderId) && (await isActiveFolderMember(pool, body.onEndFolderId, user.id))) {
    onEndFolderId = body.onEndFolderId;
  }
  const receivedAt = Date.now();
  const startedAt = momentWithin(body.startedAt, receivedAt - OLDEST_START_MS, receivedAt) ?? receivedAt;
  const title = typeof body.title === "string" ? body.title.trim().slice(0, LIMITS.titleChars) : "";
  const id = sealed
    ? await withTransaction(pool, async (db) => {
        const created = await createMeeting(db, { ownerId: user.id, title: "", source: "audio", audioSources, onEndFolderId, now: new Date(startedAt) });
        await sealMeetingIn(db, created, user, sealed);
        return created;
      })
    : await createMeeting(pool, { ownerId: user.id, title: title || DEFAULT_TITLE, source: "audio", audioSources, onEndFolderId, now: new Date(startedAt) });
  if (isCalendarEventId(body.calendarEventId)) {
    await attachPreparation(pool, user.id, body.calendarEventId, id);
    rememberInviteesLater(pool, user, body.calendarEventId, id);
  }
  return json({ id }, { status: 201 });
});
