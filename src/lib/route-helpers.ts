import type { Pool } from "pg";
import { forbidden, notFound } from "./errors";
import { isMeetingId } from "./ids";
import { readMeetingAs, renewSummarizing, setMeetingState, setSummaryStep, type AudioSource, type MeetingForViewer, type MeetingSource, type SummaryStep } from "./meetings";
import { generateNotesForMeeting } from "./notes/generate";
import { trackSummaryRun } from "./summary-runs";
import { loadAiCredential } from "./ai-keys";
import { nameSpeakersFromMeet } from "./notes/caption-names";
import { gatewaySpeakerNamer, nameAnonymousSpeakers } from "./notes/speakers";
import { reprocessPendingChunks } from "./chunks";
import { deliverCapture, dropCaptionLinesCoveredByAudio, finishAppRecording, mergeCallGaps, processHeldCallAudio, type CaptureOutcome } from "./capture";
import { liveTranscriptionOn } from "./config";
import { fillMissingSpeakers, likelyPeople, recordSpeakerSources } from "./meeting-speakers";
import { meetingAttendees } from "./meeting-invitees";
import { transcriberForUser, usesElevenLabs } from "./elevenlabs";
import { runWholePass, wholePassFor } from "./whole-pass";
import type { User } from "./users";
import { isSealedMeeting } from "./sealed-guard";

export const TAB_SPEAKER_LABEL = "Som da aba";
export const APP_SYSTEM_SPEAKER_LABEL = "Chamada";
export const MIC_SPEAKER_LABEL = "Microfone";

const MIXED_SPEAKER_LABELS = new Set([TAB_SPEAKER_LABEL, APP_SYSTEM_SPEAKER_LABEL, MIC_SPEAKER_LABEL]);

export function isMixedSpeakerLabel(speaker: string): boolean {
  return MIXED_SPEAKER_LABELS.has(speaker);
}

export type ChunkSpeakerMeeting = { source: MeetingSource; ownerName: string; audioSources: AudioSource[] };

export function chunkSpeaker(meeting: ChunkSpeakerMeeting, chunkSource: AudioSource): string {
  if (chunkSource === "tab") return meeting.source === "app" ? APP_SYSTEM_SPEAKER_LABEL : TAB_SPEAKER_LABEL;
  return meeting.source === "audio" && !meeting.audioSources.includes("tab") ? MIC_SPEAKER_LABEL : meeting.ownerName;
}

export async function requireReadableMeeting(pool: Pool, id: string, user: User): Promise<MeetingForViewer> {
  if (!isMeetingId(id)) throw notFound("Não encontrei essa reunião.");
  const found = await readMeetingAs(pool, id, { id: user.id, email: user.email });
  if (!found) throw notFound("Não encontrei essa reunião.");
  return found;
}

export async function requireOwnedMeeting(pool: Pool, id: string, user: User): Promise<MeetingForViewer> {
  const found = await requireReadableMeeting(pool, id, user);
  if (found.access.role !== "owner") throw forbidden("Só quem é dono da reunião pode mudar isso.");
  return found;
}

export async function requireEditableMeeting(pool: Pool, id: string, user: User): Promise<MeetingForViewer> {
  const found = await requireReadableMeeting(pool, id, user);
  if (found.access.role !== "owner" && !found.access.canEdit) throw forbidden("Só quem é dono da reunião ou participou da chamada pode mudar isso.");
  return found;
}

async function transcribeHeldAudio(pool: Pool, meetingId: string, ownerName: string): Promise<string | undefined> {
  const owner = await pool.query<{ owner_id: string; source: MeetingSource; audio_sources: AudioSource[] | null }>(
    "SELECT owner_id, source, audio_sources FROM meetings WHERE id = $1",
    [meetingId],
  );
  const ownerId = owner.rows[0]?.owner_id;
  const speakerMeeting: ChunkSpeakerMeeting = { source: owner.rows[0]?.source ?? "audio", ownerName, audioSources: owner.rows[0]?.audio_sources ?? [] };
  const settings = ownerId ? await usesElevenLabs(pool, ownerId) : null;
  if (ownerId && settings) {
    const target = { id: meetingId, ownerId, ownerName, source: speakerMeeting.source };
    await processHeldCallAudio(pool, meetingId, async (source, audio) => {
      await runWholePass(pool, target, wholePassFor(source), settings, audio);
    });
  }
  await reprocessPendingChunks(pool, meetingId, ownerId ? await transcriberForUser(pool, ownerId) : null, (source) => chunkSpeaker(speakerMeeting, source));
  return ownerId;
}

export function summarizeInBackground(pool: Pool, meetingId: string, ownerName: string, templateId?: string | null, { onRequest = false }: { onRequest?: boolean } = {}): void {
  const enter = (step: SummaryStep) => setSummaryStep(pool, meetingId, step).catch((error) => console.error(`[aveia] não consegui marcar a etapa ${step} em ${meetingId}`, error));
  const work = async () => {
    if (await isSealedMeeting(pool, meetingId)) {
      await setMeetingState(pool, meetingId, "ready", null);
      return;
    }
    const startedAt = Date.now();
    await enter("transcribe");
    const ownerId = await transcribeHeldAudio(pool, meetingId, ownerName);
    await mergeCallGaps(pool, meetingId, async (siblingId, siblingOwner) => {
      await transcribeHeldAudio(pool, siblingId, siblingOwner);
    }).catch((error) => console.error(`[aveia] one meeting per call: could not join the other recordings into ${meetingId}`, error));
    await enter("name-speakers");
    const meet = await nameSpeakersFromMeet(pool, meetingId).catch((error) => {
      console.error(`[aveia] não consegui juntar os nomes do Meet com as vozes em ${meetingId}`, error);
      return undefined;
    });
    await dropCaptionLinesCoveredByAudio(pool, meetingId).catch((error) => console.error(`[aveia] não consegui tirar a legenda do Meet que o áudio já cobre em ${meetingId}`, error));
    const namer = gatewaySpeakerNamer(ownerId ? await loadAiCredential(pool, ownerId) : null);
    const candidates = namer
      ? await likelyPeople(pool, meetingId).catch((error) => {
          console.error(`[aveia] não consegui listar as pessoas prováveis de ${meetingId}`, error);
          return [];
        })
      : [];
    const ai = await nameAnonymousSpeakers(pool, meetingId, namer, candidates).catch((error) => {
      console.error(`[aveia] não consegui nomear quem fala em ${meetingId}`, error);
      return undefined;
    });
    const attendees = await meetingAttendees(pool, meetingId).catch((error) => {
      console.error(`[aveia] could not read the calendar event of ${meetingId}`, error);
      return [];
    });
    await recordSpeakerSources(pool, meetingId, { meet, ai: ai?.names, aiPeople: ai?.people, attendees }).catch((error) => console.error(`[aveia] could not save who each speaker is in ${meetingId}`, error));
    await fillMissingSpeakers(pool, meetingId, attendees).catch((error) => console.error(`[aveia] could not link the speakers of ${meetingId} to people`, error));
    await enter("write-note");
    const notesStartedAt = Date.now();
    try {
      await generateNotesForMeeting(pool, meetingId, { onRequest, ...(templateId === undefined ? {} : { templateId }) });
    } finally {
      await deliverCapture(pool, meetingId, (siblingId, siblingOwner) => summarizeInBackground(pool, siblingId, siblingOwner)).catch((error) =>
        console.error(`[aveia] não consegui entregar a transcrição de ${meetingId} para quem estava na mesma chamada`, error),
      );
    }
    console.log(`[aveia] resumo de ${meetingId}: ${Date.now() - startedAt} ms no total, ${Date.now() - notesStartedAt} ms nas notas`);
  };
  trackSummaryRun(meetingId, work, { beat: () => renewSummarizing(pool, meetingId) }).catch((error) => console.error(`[aveia] resumo em segundo plano falhou para ${meetingId}`, error));
}

export async function finishAppRecordingInBackground(pool: Pool, meetingId: string, ownerName: string): Promise<CaptureOutcome | null> {
  if (liveTranscriptionOn() || (await isSealedMeeting(pool, meetingId))) {
    summarizeInBackground(pool, meetingId, ownerName);
    return null;
  }
  return finishAppRecording(pool, meetingId, (id, name) => summarizeInBackground(pool, id, name)).catch((error) => {
    console.error(`[aveia] não consegui decidir qual gravação transcreve a chamada de ${meetingId}`, error);
    summarizeInBackground(pool, meetingId, ownerName);
    return null;
  });
}
