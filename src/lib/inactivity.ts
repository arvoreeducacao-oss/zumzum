export type InactivityState = "off" | "listening" | "warning" | "stop";

export type InactivityInput = { lastSoundAt: number; now: number; stopMinutes: number; warningSeconds: number };

export function inactivityState({ lastSoundAt, now, stopMinutes, warningSeconds }: InactivityInput): InactivityState {
  if (!Number.isFinite(stopMinutes) || stopMinutes <= 0) return "off";
  const silentMs = Math.max(0, now - lastSoundAt);
  const stopMs = stopMinutes * 60_000;
  if (silentMs >= stopMs) return "stop";
  if (silentMs >= Math.max(0, stopMs - warningSeconds * 1000)) return "warning";
  return "listening";
}

export function secondsUntilStop({ lastSoundAt, now, stopMinutes }: Omit<InactivityInput, "warningSeconds">): number {
  return Math.max(0, Math.ceil((lastSoundAt + stopMinutes * 60_000 - now) / 1000));
}
