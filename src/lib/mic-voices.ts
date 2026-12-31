import type { Utterance } from "./elevenlabs";

export type MicVoices = { voices: number; biggestShare: number; talkSeconds: number; secondsPerVoice: number[] };

export type MicSpeakerPlan = { anonymousVoices: Map<number, number> };

type VoiceTalk = { voice: number; milliseconds: number };

function talkPerVoice(utterances: Utterance[]): VoiceTalk[] {
  const millisecondsByVoice = new Map<number, number>();
  for (const utterance of utterances) {
    const spoken = Math.max(0, utterance.endMs - utterance.startMs);
    millisecondsByVoice.set(utterance.speaker, (millisecondsByVoice.get(utterance.speaker) ?? 0) + spoken);
  }
  return [...millisecondsByVoice].map(([voice, milliseconds]) => ({ voice, milliseconds })).sort((left, right) => right.milliseconds - left.milliseconds || left.voice - right.voice);
}

export function measureMicVoices(utterances: Utterance[]): MicVoices {
  const perVoice = talkPerVoice(utterances).map((talk) => talk.milliseconds);
  const total = perVoice.reduce((sum, milliseconds) => sum + milliseconds, 0);
  const biggest = perVoice[0] ?? 0;
  return {
    voices: perVoice.length,
    biggestShare: total > 0 ? biggest / total : perVoice.length > 0 ? 1 : 0,
    talkSeconds: Math.round(total / 1000),
    secondsPerVoice: perVoice.map((milliseconds) => Math.round(milliseconds / 1000)),
  };
}

export function planMicSpeakers(utterances: Utterance[], hasCallAudio: boolean): MicSpeakerPlan {
  const voices = talkPerVoice(utterances);
  if (voices.length <= 1) return { anonymousVoices: new Map() };
  const ownerVoice = hasCallAudio ? voices[0]?.voice : undefined;
  const others = voices
    .map((talk) => talk.voice)
    .filter((voice) => voice !== ownerVoice)
    .sort((left, right) => left - right);
  return { anonymousVoices: new Map(others.map((voice, index) => [voice, index + 1])) };
}

export function describeMicVoices(meetingId: string, measured: MicVoices, hasCallAudio: boolean): string {
  const voices = measured.voices === 1 ? "1 voz" : `${measured.voices} vozes`;
  const perVoice = measured.secondsPerVoice.map((seconds) => `${seconds} s`).join(", ");
  return `[aveia] medição de vozes do microfone em ${meetingId}: ${voices}, a maior com ${Math.round(measured.biggestShare * 100)}% de ${measured.talkSeconds} s de fala (${perVoice}), ${hasCallAudio ? "com" : "sem"} som da chamada`;
}
