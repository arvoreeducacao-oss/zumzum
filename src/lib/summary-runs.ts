import { LIMITS } from "./config";

export const RESUMED_SUMMARY_MARK = "resumed";

export type SummaryHeartbeat = { beat: () => Promise<unknown>; everyMs?: number; forMs?: number };

const HEARTBEAT_EVERY_MS = 60_000;

type SummaryRun = { count: number; stopHeartbeat: () => void };

type GlobalWithSummaryRuns = typeof globalThis & { aveiaSummaryRuns?: Map<string, SummaryRun> };

function summaryRuns(): Map<string, SummaryRun> {
  const holder = globalThis as GlobalWithSummaryRuns;
  holder.aveiaSummaryRuns ??= new Map();
  return holder.aveiaSummaryRuns;
}

function startHeartbeat(heartbeat: SummaryHeartbeat | undefined): () => void {
  if (!heartbeat) return () => {};
  const everyMs = heartbeat.everyMs ?? HEARTBEAT_EVERY_MS;
  const stopAt = Date.now() + (heartbeat.forMs ?? LIMITS.summarizingTimeoutSeconds * 1000);
  const timer = setInterval(() => {
    if (Date.now() >= stopAt) {
      clearInterval(timer);
      return;
    }
    heartbeat.beat().catch((error) => console.error("[aveia] could not renew a running summary", error));
  }, everyMs);
  timer.unref?.();
  return () => clearInterval(timer);
}

export async function trackSummaryRun<Result>(meetingId: string, work: () => Promise<Result>, heartbeat?: SummaryHeartbeat): Promise<Result> {
  const runs = summaryRuns();
  const existing = runs.get(meetingId);
  if (existing) existing.count += 1;
  else runs.set(meetingId, { count: 1, stopHeartbeat: startHeartbeat(heartbeat) });
  try {
    return await work();
  } finally {
    const run = runs.get(meetingId);
    if (run) {
      run.count -= 1;
      if (run.count <= 0) {
        run.stopHeartbeat();
        runs.delete(meetingId);
      }
    }
  }
}

export function isSummaryRunningHere(meetingId: string): boolean {
  return summaryRuns().has(meetingId);
}
