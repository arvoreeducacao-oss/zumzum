export type Clock = { now: () => number; wait: (ms: number) => Promise<void> };

export const realClock: Clock = {
  now: () => Date.now(),
  wait: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
};

export const STOP_QUEUE_TIMEOUT_MS = 2 * 60 * 1000;
export const STOP_QUEUE_RETRY_MS = 2_000;
export const CALL_AUDIO_RETRY_DELAYS_MS = [5_000, 15_000, 30_000, 60_000, 120_000];

export async function flushUntilEmpty(
  flush: () => Promise<number>,
  options: { timeoutMs: number; retryMs: number },
  clock: Clock = realClock,
): Promise<number> {
  const deadline = clock.now() + options.timeoutMs;
  let remaining = await flush();
  while (remaining > 0 && clock.now() < deadline) {
    await clock.wait(options.retryMs);
    remaining = await flush();
  }
  return remaining;
}

export function isRetryableStatus(status: number): boolean {
  return status === 408 || status === 429 || status >= 500;
}

export async function sendWithRetry(
  send: () => Promise<Response>,
  delaysMs: readonly number[],
  clock: Clock = realClock,
): Promise<Response | null> {
  const attempt = () => send().catch(() => null);
  let response = await attempt();
  for (const delay of delaysMs) {
    if (response && !isRetryableStatus(response.status)) return response;
    await clock.wait(delay);
    response = await attempt();
  }
  return response;
}

const LATE_SUMMARIES_KEY = "aveia:late-summaries";

type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

function browserStore(): KeyValueStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

export function readLateSummaries(store: KeyValueStore | null = browserStore()): string[] {
  if (!store) return [];
  try {
    const parsed: unknown = JSON.parse(store.getItem(LATE_SUMMARIES_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter((value): value is string => typeof value === "string") : [];
  } catch {
    return [];
  }
}

export function writeLateSummaries(meetingIds: string[], store: KeyValueStore | null = browserStore()): void {
  if (!store) return;
  try {
    store.setItem(LATE_SUMMARIES_KEY, JSON.stringify([...new Set(meetingIds)]));
  } catch {}
}

export type LateSummaryOutcome = "done" | "wait";

export function lateSummaryOutcome(status: number, body: unknown): LateSummaryOutcome {
  if (status === 202 && typeof body === "object" && body !== null && (body as { already?: unknown }).already === true) return "wait";
  if (isRetryableStatus(status)) return "wait";
  return "done";
}
