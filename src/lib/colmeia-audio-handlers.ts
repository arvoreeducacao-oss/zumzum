import { createHash, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { LIMITS } from "./config";
import { getPool } from "./db";
import { colmeiaTarget, recordAudioRequest } from "./colmeia";
import { AUDIO_OVERHEAD_BYTES, ENVELOPE_BYTES, isCanonicalUuid } from "./channel-seal";
import { colmeiaAudioSettings, colmeiaChannelKeyView, keepAppSealedAudio } from "./colmeia-audio";
import { badRequest, HttpError, notFound } from "./errors";
import { errorResponse, json, readBodyBytes, type AppRouteInput } from "./http";
import { isMeetingId } from "./ids";
import { dataDirectory } from "./paths";
import { requireOwnedMeeting } from "./route-helpers";

export const COLMEIA_APP_AUDIO_BYTES = LIMITS.callAudioBytes + AUDIO_OVERHEAD_BYTES;
const AUDIO_MIME_PATTERN = /^audio\/[a-z0-9][a-z0-9.+-]{0,63}$/;
const SHA256_PATTERN = /^[0-9a-f]{64}$/;
const ENVELOPE_PATTERN = /^[A-Za-z0-9_-]{107}$/;

export async function readColmeiaAudioKey(): Promise<Response> {
  const key = await colmeiaChannelKeyView();
  return json(key ?? { keyId: null, publicKey: null, fingerprint: null });
}

export async function receiveAppSealedAudio({ request, user, params, pool }: AppRouteInput<{ id: string }>): Promise<Response> {
  const { meeting } = await requireOwnedMeeting(pool, params.id, user);
  if (meeting.deletedAt) throw badRequest("Esta reunião está na lixeira.", "trashed");
  const query = new URL(request.url).searchParams;
  const audioId = (query.get("audioId") ?? "").toLowerCase();
  const keyId = (query.get("keyId") ?? "").toLowerCase();
  if (!isCanonicalUuid(audioId) || !isCanonicalUuid(keyId)) throw badRequest("Informe audioId e keyId.", "bad-ids");
  const envelope = query.get("envelope") ?? "";
  if (!ENVELOPE_PATTERN.test(envelope) || Buffer.from(envelope, "base64url").byteLength !== ENVELOPE_BYTES) throw badRequest("Informe o envelope da chave do áudio.", "bad-envelope");
  const bytes = Number(query.get("bytes"));
  if (!Number.isSafeInteger(bytes) || bytes <= AUDIO_OVERHEAD_BYTES || bytes > COLMEIA_APP_AUDIO_BYTES) throw badRequest("Informe bytes com o tamanho do áudio cifrado.", "bad-bytes");
  const sha256 = (query.get("sha256") ?? "").toLowerCase();
  if (!SHA256_PATTERN.test(sha256)) throw badRequest("Informe sha256 do áudio cifrado.", "bad-sha256");
  const mime = (query.get("mime") ?? "").split(";")[0]!.trim().toLowerCase();
  if (!AUDIO_MIME_PATTERN.test(mime)) throw badRequest("Informe o tipo do áudio.", "bad-mime");
  const ciphertext = await readBodyBytes(request, COLMEIA_APP_AUDIO_BYTES);
  if (ciphertext.byteLength !== bytes) throw badRequest("O áudio cifrado não tem o tamanho informado.", "bad-sealed");
  if (createHash("sha256").update(ciphertext).digest("hex") !== sha256) throw badRequest("O áudio cifrado não confere com o sha256 informado.", "bad-sealed");
  const kept = await keepAppSealedAudio(pool, { meetingId: meeting.id, audioId, keyId, envelope, mime, bytes, sha256, ciphertext }, dataDirectory());
  if (kept === null) throw new HttpError(409, "colmeia-audio-off", "O cofre não está ligado neste servidor.");
  if (kept === "full") throw new HttpError(413, "colmeia-audio-full", "Já há áudio demais guardado para o cofre.");
  if (kept === "taken") throw new HttpError(409, "colmeia-audio-id-taken", "Esse audioId já pertence a outra reunião.");
  return json({ status: kept });
}

function sameSecret(received: string, expected: string): boolean {
  const left = createHash("sha256").update(received).digest();
  const right = createHash("sha256").update(expected).digest();
  return expected.length > 0 && timingSafeEqual(left, right);
}

function bearerOf(request: Request): string {
  const header = request.headers.get("authorization") ?? "";
  return header.toLowerCase().startsWith("bearer ") ? header.slice(7).trim() : "";
}

export async function requestColmeiaAudio(request: Request, externalId: string, pool: Pool = getPool(), env: Record<string, string | undefined> = process.env): Promise<Response> {
  try {
    const target = colmeiaTarget(env);
    if (!target || !colmeiaAudioSettings(env)) throw notFound();
    if (!sameSecret(bearerOf(request), target.token)) throw new HttpError(401, "unauthorized", "Token inválido.");
    if (!isMeetingId(externalId)) throw notFound("Não conheço essa reunião.");
    const delivered = await pool.query("SELECT 1 FROM colmeia_deliveries d JOIN meetings m ON m.id = d.meeting_id WHERE d.meeting_id = $1 AND d.state = 'sent' AND m.deleted_at IS NULL", [externalId]);
    if ((delivered.rowCount ?? 0) === 0) throw notFound("Não conheço essa reunião.");
    const kept = await pool.query("SELECT 1 FROM colmeia_audio_files WHERE meeting_id = $1 AND sent_at IS NULL", [externalId]);
    if ((kept.rowCount ?? 0) === 0) throw new HttpError(410, "audio-gone", "O áudio desta reunião já foi apagado.");
    await recordAudioRequest(pool, externalId);
    return json({ status: "accepted" }, { status: 202 });
  } catch (error) {
    return errorResponse(error);
  }
}
