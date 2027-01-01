import { audioDurationMs, audioTypeOf } from "./audio-file";
import { answerOf, api, ApiError } from "./client-api";
import { newSealedSession, recordingStartBody, sealAudioFile, type SealedOwner } from "./sealed-recording";
import { meetingStartWraps } from "./web-seal";

export const MAX_SHARED_AUDIO_BYTES = 96 * 1024 * 1024;

export type KeptAudio = { meetingId: string; endedAt: number };

async function readableType(file: File): Promise<string> {
  if (file.size > MAX_SHARED_AUDIO_BYTES) throw new ApiError(413, "too-big", "O áudio passa de 96 MB. Mande um arquivo menor.");
  const mime = await audioTypeOf(file);
  if (!mime) throw new ApiError(400, "unreadable-audio", "Não consegui ler esse arquivo. Compartilhe um áudio.");
  return mime;
}

export async function keepSealedAudio(file: File, owner: SealedOwner): Promise<KeptAudio> {
  const mime = await readableType(file);
  const endedAt = Date.now();
  const startedAt = endedAt - (await audioDurationMs(file));
  const start = recordingStartBody({ sources: ["mic"], onEndFolderId: null }, meetingStartWraps(owner.sodium, owner.key, owner.boxPublicKey));
  const { id } = await api<{ id: string }>("/api/meetings", { body: { ...start, startedAt } });
  try {
    await sealAudioFile(newSealedSession(id, owner), { audio: file, mime, startedAt });
  } catch (error) {
    await api(`/api/meetings/${id}`, { method: "DELETE" }).catch(() => undefined);
    throw error;
  }
  return { meetingId: id, endedAt };
}

export async function keepOpenAudio(file: File): Promise<string> {
  const mime = await readableType(file);
  const response = await fetch("/api/meetings/import", { method: "POST", headers: { "content-type": mime }, body: file, credentials: "same-origin" });
  return (await answerOf<{ id: string }>(response)).id;
}
