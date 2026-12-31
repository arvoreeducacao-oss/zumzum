export type HeardSource = "mic" | "tab";

export type HearingProblem = "microphone-stopped" | "nothing-heard" | "quiet-microphone" | "no-words";

export const MICROPHONE_STOPPED_AFTER_MS = 15_000;
export const NOTHING_AT_START_AFTER_MS = 60_000;
export const NOTHING_LATER_AFTER_MS = 5 * 60_000;
export const QUIET_MICROPHONE_AFTER_MS = 5 * 60_000;
export const TAB_STILL_TALKING_MS = 60_000;
export const NO_WORDS_AFTER_MS = 3 * 60_000;
export const REOPEN_MUTED_AFTER_MS = 10_000;
const WORDLESS_AUDIO_MS = 60_000;
const STILL_WORDLESS_MS = 60_000;
const LONGEST_TICK_MS = 70_000;
const OVERLAPPING_SAMPLES_MS = 500;
const SOUND_SAMPLES = 4;
const QUICK_REOPENS = 3;
const SLOW_REOPEN_MS = 60_000;
const SAME_WARNING_AGAIN_MS = 10 * 60_000;

export const HEARING_MESSAGES: Record<HearingProblem, { title: string; detail: string }> = {
  "microphone-stopped": {
    title: "O microfone parou de mandar som",
    detail: "Confira se ele está conectado e, no cadeado ao lado do endereço, qual microfone o ZumZum usa.",
  },
  "nothing-heard": {
    title: "Não estou ouvindo nada",
    detail: "A gravação continua, mas pode sair vazia. Confira no cadeado ao lado do endereço qual microfone o ZumZum usa e, se a reunião é numa aba, se ela tem som.",
  },
  "quiet-microphone": {
    title: "Não ouço o seu microfone",
    detail: "Ouço a aba da reunião, mas nada do microfone desde o começo. Confira no cadeado ao lado do endereço qual microfone o ZumZum usa e se ele está ligado.",
  },
  "no-words": {
    title: "Ouço som, mas nenhuma fala virou texto",
    detail: "A gravação continua. Fale mais perto do microfone e confira no cadeado ao lado do endereço se ele é o certo.",
  },
};

type SourceSound = { loudSamples: number; sampledAt: number | null; firstHeardAt: number | null; lastHeardAt: number | null };

const noSound = (): SourceSound => ({ loudSamples: 0, sampledAt: null, firstHeardAt: null, lastHeardAt: null });

export class RecordingHearing {
  private recordedMs = 0;
  private tickedAt: number | null = null;
  private gaps: { endedAt: number; ms: number }[] = [];
  private listened = false;
  private deafSince: number | null = null;
  private hasMicrophone = false;
  private sounds: Record<HeardSource, SourceSound> = { mic: noSound(), tab: noSound() };
  private wordless: { firstAt: number; lastAt: number; audioMs: number } | null = null;

  sample(source: HeardSource, loud: boolean, now: number): void {
    const sound = this.sounds[source];
    if (source === "mic") this.hasMicrophone = true;
    this.listened = true;
    const overlaps = sound.sampledAt === null || now - sound.sampledAt < OVERLAPPING_SAMPLES_MS;
    sound.sampledAt = now;
    sound.loudSamples = loud ? sound.loudSamples + 1 : 0;
    if (loud && (sound.loudSamples >= SOUND_SAMPLES || !overlaps)) this.hear(source);
  }

  transcribed(source: HeardSource, heard: boolean, audioMs: number, endedAt: number): void {
    if (heard) {
      this.wordless = null;
      const age = Math.max(0, (this.tickedAt ?? endedAt) - endedAt - this.notRecordedSince(endedAt));
      this.hear(source, Math.max(0, this.recordedMs - age));
      return;
    }
    this.wordless ??= { firstAt: this.recordedMs, lastAt: this.recordedMs, audioMs: 0 };
    this.wordless.lastAt = this.recordedMs;
    this.wordless.audioMs += audioMs;
  }

  tick(now: number, paused: boolean, microphoneDeaf: boolean): void {
    const since = Math.max(0, now - (this.tickedAt ?? now));
    const recorded = !paused && (this.listened || microphoneDeaf) ? Math.min(since, LONGEST_TICK_MS) : 0;
    this.recordedMs += recorded;
    if (since > recorded) this.addGap(now, since - recorded);
    this.tickedAt = now;
    this.listened = false;
    if (!microphoneDeaf) this.deafSince = null;
    else this.deafSince ??= this.recordedMs;
  }

  problem(): HearingProblem | null {
    if (this.deafSince !== null && this.recordedMs - this.deafSince >= MICROPHONE_STOPPED_AFTER_MS) return "microphone-stopped";
    if (this.nothingHeard()) return "nothing-heard";
    if (this.quietMicrophone()) return "quiet-microphone";
    return this.withoutWords() ? "no-words" : null;
  }

  private addGap(now: number, ms: number): void {
    const last = this.gaps.at(-1);
    if (last && last.endedAt === this.tickedAt) {
      last.endedAt = now;
      last.ms += ms;
      return;
    }
    this.gaps.push({ endedAt: now, ms });
  }

  private notRecordedSince(at: number): number {
    return this.gaps.filter((gap) => gap.endedAt > at).reduce((total, gap) => total + gap.ms, 0);
  }

  private hear(source: HeardSource, at: number = this.recordedMs): void {
    this.sounds[source].firstHeardAt ??= at;
    this.sounds[source].lastHeardAt = Math.max(this.sounds[source].lastHeardAt ?? 0, at);
  }

  private nothingHeard(): boolean {
    const { mic, tab } = this.sounds;
    if (mic.lastHeardAt === null && tab.lastHeardAt === null) return this.recordedMs >= NOTHING_AT_START_AFTER_MS;
    return this.recordedMs - Math.max(mic.lastHeardAt ?? 0, tab.lastHeardAt ?? 0) >= NOTHING_LATER_AFTER_MS;
  }

  private quietMicrophone(): boolean {
    const { mic, tab } = this.sounds;
    if (!this.hasMicrophone || mic.firstHeardAt !== null || tab.firstHeardAt === null || tab.lastHeardAt === null) return false;
    return this.recordedMs - tab.lastHeardAt <= TAB_STILL_TALKING_MS && this.recordedMs - tab.firstHeardAt >= QUIET_MICROPHONE_AFTER_MS;
  }

  private withoutWords(): boolean {
    if (!this.wordless || this.wordless.audioMs < WORDLESS_AUDIO_MS) return false;
    return this.recordedMs - this.wordless.firstAt >= NO_WORDS_AFTER_MS && this.recordedMs - this.wordless.lastAt <= STILL_WORDLESS_MS;
  }
}

export class MicrophoneReopening {
  private deafSince: number | null = null;
  private triedAt: number | null = null;
  private tries = 0;

  shouldTry(track: { ended: boolean; muted: boolean }, now: number): boolean {
    if (!track.ended && !track.muted) {
      this.deafSince = null;
      this.triedAt = null;
      this.tries = 0;
      return false;
    }
    this.deafSince ??= now;
    if (!track.ended && now - this.deafSince < REOPEN_MUTED_AFTER_MS) return false;
    if (this.triedAt !== null && now - this.triedAt < (this.tries < QUICK_REOPENS ? REOPEN_MUTED_AFTER_MS : SLOW_REOPEN_MS)) return false;
    this.triedAt = now;
    this.tries += 1;
    return true;
  }
}

export class WarningsSent {
  private sent = new Map<HearingProblem, number>();

  isNew(problem: HearingProblem, now: number): boolean {
    const before = this.sent.get(problem);
    if (before !== undefined && now - before < SAME_WARNING_AGAIN_MS) return false;
    this.sent.set(problem, now);
    return true;
  }
}
