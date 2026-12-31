import { getPool } from "@/lib/db";
import { LIMITS, publicBaseUrl } from "@/lib/config";
import { HttpError } from "@/lib/errors";
import { resolveAppUser } from "@/lib/http";
import { ACCEPTED_RECORDING_TYPE, importRecording } from "@/lib/recording-import";

export const dynamic = "force-dynamic";

const SHARED_FILE_FIELD = "audio";
const FORM_OVERHEAD_BYTES = 1024 * 1024;

function goTo(request: Request, path: string): Response {
  return Response.redirect(new URL(path, publicBaseUrl(request)), 303);
}

function refused(request: Request, code: string): Response {
  return goTo(request, `/configuracoes/celular?erro=${encodeURIComponent(code)}`);
}

export async function POST(request: Request): Promise<Response> {
  if (request.headers.get("sec-fetch-site") === "cross-site") return refused(request, "outro-site");
  const pool = getPool();
  const user = await resolveAppUser(request.headers, pool);
  if (!user) return goTo(request, "/");
  if (Number(request.headers.get("content-length") ?? 0) > LIMITS.callAudioBytes + FORM_OVERHEAD_BYTES) return refused(request, "too-big");
  let file: FormDataEntryValue | null;
  try {
    file = (await request.formData()).get(SHARED_FILE_FIELD);
  } catch {
    return refused(request, "empty-audio");
  }
  if (!(file instanceof File)) return refused(request, "empty-audio");
  if (file.size > LIMITS.callAudioBytes) return refused(request, "too-big");
  if (file.type && !ACCEPTED_RECORDING_TYPE.test(file.type)) return refused(request, "unreadable-audio");
  try {
    const id = await importRecording(pool, user, new Uint8Array(await file.arrayBuffer()));
    return goTo(request, `/n/${id}`);
  } catch (error) {
    if (error instanceof HttpError && error.status < 500) return refused(request, error.code);
    console.error("[aveia] could not import a shared recording", error);
    return refused(request, "internal");
  }
}
