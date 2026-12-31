import { holdCallAudio } from "./capture";
import { chunkLineKey, ingestAudioChunk } from "./chunks";
import { LIMITS, liveTranscriptionOn } from "./config";
import { transcriberForUser, usesElevenLabs } from "./elevenlabs";
import { badRequest, HttpError } from "./errors";
import { json, readBodyBytes, type AppRouteInput } from "./http";
import {
  addAudioSource,
  chunkSegmentWindow,
  hasWholePassLines,
  isReceivingAppAudio,
  listTranscriptLinesByKey,
  markAudioArrived,
  type MeetingSource,
} from "./meetings";
import { dataDirectory } from "./paths";
import { chunkSpeaker, requireOwnedMeeting } from "./route-helpers";
import { refuseOpenRecording, refuseSealed } from "./sealed-guard";
import { CALL_PASS, MIC_PASS, runWholePass, type WholePass } from "./whole-pass";

type MeetingParams = { id: string };

const LATE_CHUNK_WINDOW_MS = 24 * 60 * 60 * 1000;
const LONGEST_CHUNK_MS = 10 * 60 * 1000;
const AUDIO_MIME_PATTERN = /^audio\/[a-z0-9.+-]+(;\s*codecs=[a-z0-9.,"\s-]+)?$/i;

const WRONG_SOURCE: Record<MeetingSource, string> = {
  audio: "Esta reunião não é gravada por áudio.",
  app: "Esta reunião não foi gravada pelo app.",
  captions: "Esta reunião não é gravada por áudio.",
  granola: "Esta reunião veio do Granola e não grava áudio.",
};

function logSafeValue(value: string | null): string {
  if (value === null) return "none";
  return value.replace(/[^\w.:-]/g, "?").slice(0, 40);
}

export function describeRefusedChunk(request: Request, meetingId: string, error: HttpError): string {
  const url = new URL(request.url);
  const query = url.searchParams;
  return [
    `[aveia] refused audio chunk for meeting ${logSafeValue(meetingId)}: ${error.status} ${logSafeValue(error.code)}`,
    `source=${logSafeValue(query.get("source"))}`,
    `at=${logSafeValue(query.get("at"))}`,
    `bytes=${logSafeValue(request.headers.get("content-length"))}`,
  ].join(" ");
}

export function audioChunkHandler(acceptedSource: MeetingSource, options: { returnText?: boolean } = {}) {
  const ingest = ingestChunkRequest(acceptedSource, options);
  return async (input: AppRouteInput<MeetingParams>): Promise<Response> => {
    try {
      return await ingest(input);
    } catch (error) {
      if (error instanceof HttpError && error.status >= 400 && error.status < 500) {
        console.warn(describeRefusedChunk(input.request, input.params.id, error));
      }
      throw error;
    }
  };
}

function ingestChunkRequest(acceptedSource: MeetingSource, options: { returnText?: boolean }) {
  return async ({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> => {
    const { meeting } = await requireOwnedMeeting(pool, params.id, user);
    await refuseSealed(pool, params.id);
    if (meeting.source !== acceptedSource) throw badRequest(WRONG_SOURCE[acceptedSource]);
    if (acceptedSource === "audio") refuseOpenRecording(user);
    if (meeting.deletedAt) throw badRequest("Esta reunião está na lixeira.");
    if (meeting.endedAt && Date.now() - meeting.endedAt.getTime() > LATE_CHUNK_WINDOW_MS) {
      throw badRequest("Esta gravação terminou há mais de um dia.");
    }
    const url = new URL(request.url);
    const source = url.searchParams.get("source");
    if (source !== "mic" && source !== "tab") throw badRequest("Informe source=mic ou source=tab.");
    const at = Number(url.searchParams.get("at"));
    if (!Number.isSafeInteger(at) || at <= 0 || at > Date.now() + 5 * 60 * 1000) {
      throw badRequest("Informe at com o instante do trecho em milissegundos.");
    }
    const reportedMs = Number(url.searchParams.get("ms"));
    const durationMs = Number.isSafeInteger(reportedMs) && reportedMs > 0 && reportedMs <= LONGEST_CHUNK_MS ? reportedMs : undefined;
    const mime = (request.headers.get("content-type") ?? "").trim();
    if (!AUDIO_MIME_PATTERN.test(mime)) throw badRequest("O trecho precisa ser um arquivo de áudio.");
    const audio = await readBodyBytes(request, LIMITS.audioChunkBytes);
    if (audio.byteLength === 0) throw badRequest("O trecho veio vazio.");
    if (meeting.source === "app" && (await hasWholePassLines(pool, meeting.id, source, chunkSegmentWindow(meeting, at)))) {
      throw source === "tab"
        ? new HttpError(409, "speakers-separated", "As vozes da chamada já foram separadas; este trecho do som do sistema não entra mais.")
        : new HttpError(409, "mic-transcribed-whole", "A voz do microfone já foi transcrita inteira; este trecho não entra mais.");
    }
    if (meeting.source === "audio" && source === "tab" && (await hasWholePassLines(pool, meeting.id, source, chunkSegmentWindow(meeting, at)))) {
      return json({ status: "transcribed", duplicate: true });
    }
    const audioSources = meeting.source === "audio" && !meeting.audioSources.includes(source) ? await addAudioSource(pool, meeting.id, source) : meeting.audioSources;
    const outcome = await ingestAudioChunk(
      pool,
      {
        meetingId: meeting.id,
        source,
        at,
        audio,
        mime,
        durationMs,
        speaker: chunkSpeaker({ source: meeting.source, ownerName: meeting.ownerName, audioSources }, source),
      },
      liveTranscriptionOn() ? await transcriberForUser(pool, user.id) : null,
      dataDirectory(),
    );
    await markAudioArrived(pool, meeting.id);
    if (options.returnText) {
      const lines = outcome.status === "transcribed" ? await listTranscriptLinesByKey(pool, meeting.id, chunkLineKey(source, at)) : [];
      return json({ status: outcome.status, duplicate: outcome.duplicate, text: outcome.text, lines });
    }
    const transcribedNow = outcome.status === "transcribed" && !outcome.duplicate;
    return json({ status: outcome.status, duplicate: outcome.duplicate, ...(transcribedNow ? { heard: Boolean(outcome.text?.trim()) } : {}) });
  };
}

function wholeAudioHandler(acceptedSource: MeetingSource, pass: WholePass) {
  return async ({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> => {
    const { meeting } = await requireOwnedMeeting(pool, params.id, user);
    await refuseSealed(pool, params.id);
    if (meeting.source !== acceptedSource) throw badRequest(WRONG_SOURCE[acceptedSource]);
    if (acceptedSource === "audio") refuseOpenRecording(user);
    if (meeting.state !== "recording" && !isReceivingAppAudio(meeting)) throw badRequest("Esta gravação já terminou.");
    const settings = await usesElevenLabs(pool, user.id);
    if (!settings) throw badRequest(pass.notEnabled);
    const startedAt = Number(new URL(request.url).searchParams.get("at"));
    if (!Number.isSafeInteger(startedAt) || startedAt < meeting.startedAt.getTime() - 60_000 || startedAt > Date.now()) {
      throw badRequest(pass.missingStart);
    }
    const mime = (request.headers.get("content-type") ?? "").trim();
    if (!AUDIO_MIME_PATTERN.test(mime)) throw badRequest("O arquivo precisa ser de áudio.");
    const audio = await readBodyBytes(request, LIMITS.callAudioBytes);
    if (audio.byteLength === 0) throw badRequest("O áudio veio vazio.");
    await markAudioArrived(pool, meeting.id);
    if (meeting.source === "app" && !liveTranscriptionOn()) {
      await holdCallAudio(pool, { meetingId: meeting.id, source: pass.source, startedAt, mime, audio }, dataDirectory());
      await markAudioArrived(pool, meeting.id);
      return json({ replaced: 0, held: true });
    }
    const replaced = await runWholePass(pool, { id: meeting.id, ownerId: meeting.ownerId, ownerName: meeting.ownerName, source: meeting.source }, pass, settings, { startedAt, audio, mime });
    return json({ replaced });
  };
}

export function callAudioHandler(acceptedSource: MeetingSource) {
  return wholeAudioHandler(acceptedSource, CALL_PASS);
}

export function micAudioHandler() {
  return wholeAudioHandler("app", MIC_PASS);
}
