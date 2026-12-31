export type RecordingClock = { startedAt: number; recordedMs: number; runningSince: number | null };

export function clockFrom(startedAt: number): RecordingClock {
  return { startedAt, recordedMs: 0, runningSince: startedAt };
}

export function pauseClock(clock: RecordingClock, now: number): RecordingClock {
  return { ...clock, recordedMs: recordedMsAt(clock, now), runningSince: null };
}

export function resumeClock(clock: RecordingClock, now: number): RecordingClock {
  return clock.runningSince === null ? { ...clock, runningSince: now } : clock;
}

export function recordedMsAt({ recordedMs, runningSince }: Omit<RecordingClock, "startedAt">, now: number): number {
  return recordedMs + (runningSince === null ? 0 : Math.max(0, now - runningSince));
}
