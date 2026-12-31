import { LIMITS } from "./config";
import { badRequest, HttpError, notFound } from "./errors";
import { json, readBodyBytes, type AppRouteInput } from "./http";
import { requireOwnedMeeting, requireReadableMeeting } from "./route-helpers";
import { cleanScreenshotContext, countScreenshots, readScreenshot, saveScreenshot, screenshotMimeOf } from "./screenshots";
import { refuseSealed } from "./sealed-guard";

const EARLIEST_BEFORE_START_MS = 60_000;
const LATEST_AFTER_END_MS = 60_000;
const CLOCK_SKEW_MS = 5 * 60 * 1000;
const LATE_UPLOAD_WINDOW_MS = 24 * 60 * 60 * 1000;

export async function receiveScreenshot({ request, user, params, pool }: AppRouteInput<{ id: string }>): Promise<Response> {
  const { meeting } = await requireOwnedMeeting(pool, params.id, user);
  await refuseSealed(pool, params.id);
  if (meeting.deletedAt) throw badRequest("Esta reunião está na lixeira.");
  if (meeting.endedAt && Date.now() - meeting.endedAt.getTime() > LATE_UPLOAD_WINDOW_MS) {
    throw badRequest("Esta gravação terminou há mais de um dia.");
  }
  const query = new URL(request.url).searchParams;
  const at = Number(query.get("at"));
  const earliest = meeting.startedAt.getTime() - EARLIEST_BEFORE_START_MS;
  const latest = Math.min(Date.now() + CLOCK_SKEW_MS, meeting.endedAt ? meeting.endedAt.getTime() + LATEST_AFTER_END_MS : Number.POSITIVE_INFINITY);
  if (!Number.isSafeInteger(at) || at < earliest || at > latest) {
    throw badRequest("Informe at com o instante da print, dentro da reunião.");
  }
  const image = await readBodyBytes(request, LIMITS.screenshotBytes);
  const mime = screenshotMimeOf(image);
  if (!mime) throw badRequest("A print precisa ser JPEG ou PNG.");
  if ((await countScreenshots(pool, meeting.id)) >= LIMITS.screenshotsPerMeeting) {
    throw new HttpError(409, "too-many-screenshots", `Esta reunião já tem ${LIMITS.screenshotsPerMeeting} prints.`);
  }
  const saved = await saveScreenshot(pool, {
    meetingId: meeting.id,
    at: new Date(at),
    mime,
    image,
    app: cleanScreenshotContext(query.get("app")),
    window: cleanScreenshotContext(query.get("window")),
  });
  return json(saved);
}

export async function sendScreenshot({ user, params, pool }: AppRouteInput<{ id: string; screenshotId: string }>): Promise<Response> {
  const { meeting, access } = await requireReadableMeeting(pool, params.id, user);
  if (!access.canReadTranscript) throw notFound("Não encontrei essa print.");
  const screenshot = await readScreenshot(pool, meeting.id, params.screenshotId);
  if (!screenshot) throw notFound("Não encontrei essa print.");
  return new Response(new Uint8Array(screenshot.image), {
    headers: {
      "content-type": screenshot.mime,
      "content-length": String(screenshot.image.byteLength),
      "cache-control": "private, max-age=31536000, immutable",
      "x-content-type-options": "nosniff",
      "content-security-policy": "default-src 'none'",
    },
  });
}
