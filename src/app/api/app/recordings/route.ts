import { requireRecordingVersion } from "@/lib/app-version";
import { LIMITS, primaryPublicUrl } from "@/lib/config";
import { badRequest } from "@/lib/errors";
import { extRoute, json, readBodyBytes } from "@/lib/http";
import { ACCEPTED_RECORDING_TYPE, importRecording } from "@/lib/recording-import";

export const dynamic = "force-dynamic";

export const POST = extRoute(async ({ request, user, pool }) => {
  requireRecordingVersion(request);
  const type = (request.headers.get("content-type") ?? "").trim();
  if (!ACCEPTED_RECORDING_TYPE.test(type)) throw badRequest("Envie o arquivo de áudio da gravação.");
  const audio = await readBodyBytes(request, LIMITS.callAudioBytes);
  const url = new URL(request.url);
  const id = await importRecording(pool, user, audio, { startedAt: url.searchParams.get("at"), title: url.searchParams.get("title") });
  return json({ id, url: `${primaryPublicUrl(request)}/n/${id}` }, { status: 201 });
}, "app");
