import { LIMITS } from "@/lib/config";
import { badRequest } from "@/lib/errors";
import { appRoute, json, readBodyBytes } from "@/lib/http";
import { ACCEPTED_RECORDING_TYPE, importRecording } from "@/lib/recording-import";

export const dynamic = "force-dynamic";

export const POST = appRoute(async ({ request, user, pool }) => {
  const type = (request.headers.get("content-type") ?? "").trim();
  if (!ACCEPTED_RECORDING_TYPE.test(type)) throw badRequest("Envie o arquivo de áudio da gravação.");
  const audio = await readBodyBytes(request, LIMITS.callAudioBytes);
  return json({ id: await importRecording(pool, user, audio) }, { status: 201 });
});
