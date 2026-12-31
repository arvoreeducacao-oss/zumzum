import type { Pool } from "pg";
import { keytermsForUser, separateSpeakers, type ElevenLabsSettings } from "./elevenlabs";
import { findEchoedSpeech } from "./echo";
import {
  lastLineAt,
  markAudioArrived,
  replaceLinesWithWholePass,
  segmentStartOf,
  wholePassWindow,
  type AudioSource,
  type MeetingSource,
} from "./meetings";
import { describeMicVoices, measureMicVoices, planMicSpeakers } from "./mic-voices";
import { ANONYMOUS_SPEAKER_PREFIX } from "./notes/speakers";

const SEPARATION_SHORTFALL_TOLERANCE_MS = 2 * 60 * 1000;
const SEPARATION_OVERSHOOT_TOLERANCE_MS = 60 * 1000;

type SpeakerContext = { ownerName: string; speakersBefore: number; micVoices: Map<number, number> };

export type WholePass = {
  source: AudioSource;
  what: string;
  notEnabled: string;
  missingStart: string;
  speakerOf: (utterance: { speaker: number }, context: SpeakerContext) => string;
};

function anonymousSpeaker(position: number, speakersBefore: number): string {
  return `${ANONYMOUS_SPEAKER_PREFIX}${position + speakersBefore}`;
}

function micSpeaker(utterance: { speaker: number }, { ownerName, speakersBefore, micVoices }: SpeakerContext): string {
  const position = micVoices.get(utterance.speaker);
  return position === undefined ? ownerName : anonymousSpeaker(position, speakersBefore);
}

export const CALL_PASS: WholePass = {
  source: "tab",
  what: "separação de vozes",
  notEnabled: "A separação de quem fala não está ligada para esta conta.",
  missingStart: "Informe at com o instante em que o som da aba começou.",
  speakerOf: (utterance, { speakersBefore }) => anonymousSpeaker(utterance.speaker, speakersBefore),
};

export const MIC_PASS: WholePass = {
  source: "mic",
  what: "transcrição inteira do microfone",
  notEnabled: "A transcrição pela ElevenLabs não está ligada para esta conta.",
  missingStart: "Informe at com o instante em que o microfone começou.",
  speakerOf: micSpeaker,
};

export type WholePassTarget = { id: string; ownerId: string; ownerName: string; source: MeetingSource };

export type WholePassAudio = { startedAt: number; audio: Uint8Array; mime: string };

export async function runWholePass(pool: Pool, target: WholePassTarget, pass: WholePass, settings: ElevenLabsSettings, input: WholePassAudio): Promise<number> {
  const { startedAt, audio, mime } = input;
  const passStartedAt = Date.now();
  const utterances = await separateSpeakers(settings, { audio, mime, language: "pt", keyterms: await keytermsForUser(pool, target.ownerId) });
  console.log(`[aveia] ${pass.what} de ${target.id}: ${Math.round(audio.byteLength / 1024)} KB em ${Date.now() - passStartedAt} ms`);
  await markAudioArrived(pool, target.id);
  if (utterances.length === 0) return 0;
  const coveredUntil = startedAt + Math.max(...utterances.map((utterance) => utterance.endMs));
  if (coveredUntil > Date.now() + SEPARATION_OVERSHOOT_TOLERANCE_MS) {
    console.error(
      `[aveia] ${pass.what} descartada em ${target.id}: o áudio vai até ${new Date(coveredUntil).toISOString()}, depois de agora, então o som veio na velocidade errada`,
    );
    return 0;
  }
  const segment = wholePassWindow({ segmentStartedAt: await segmentStartOf(pool, target.id) }, startedAt);
  let micVoices = new Map<number, number>();
  if (pass.source === "mic") {
    const hasCallAudio = (await lastLineAt(pool, target.id, "tab", segment)) !== null;
    console.log(describeMicVoices(target.id, measureMicVoices(utterances), hasCallAudio));
    const echoed = hasCallAudio
      ? await findEchoedSpeech(
          pool,
          target.id,
          utterances.map((utterance) => ({ at: startedAt + utterance.startMs, text: utterance.text })),
        )
      : new Set<number>();
    micVoices = planMicSpeakers(
      utterances.filter((_utterance, index) => !echoed.has(index)),
      hasCallAudio,
    ).anonymousVoices;
  }
  const recordedUntil = await lastLineAt(pool, target.id, pass.source, segment);
  if (recordedUntil !== null && coveredUntil < recordedUntil - SEPARATION_SHORTFALL_TOLERANCE_MS) {
    console.error(
      `[aveia] ${pass.what} descartada em ${target.id}: cobre até ${new Date(coveredUntil).toISOString()}, mas as falas vão até ${new Date(recordedUntil).toISOString()}`,
    );
    return 0;
  }
  return replaceLinesWithWholePass(
    pool,
    target.id,
    pass.source,
    {
      startedAt,
      lines: (speakersBefore) =>
        utterances.map((utterance) => ({
          speaker: pass.speakerOf(utterance, { ownerName: target.ownerName, speakersBefore, micVoices }),
          text: utterance.text,
          at: startedAt + utterance.startMs,
        })),
    },
    { settlePendingChunks: target.source === "app" },
  );
}

export function wholePassFor(source: AudioSource): WholePass {
  return source === "tab" ? CALL_PASS : MIC_PASS;
}

