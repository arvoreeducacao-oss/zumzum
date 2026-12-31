export type PendingStop = { meetingId: string; at: number };

type KeyValueStore = Pick<Storage, "getItem" | "setItem">;

type StopTools = {
  now: number;
  waitingParts: (meetingId: string) => Promise<number>;
  stop: (meetingId: string) => Promise<number | null>;
};

const PENDING_STOPS_KEY = "zumzum:pending-stops";
const SERVER_CLOSES_AFTER_MS = 6 * 60 * 60 * 1000;

function browserStore(): KeyValueStore | null {
  try {
    return typeof localStorage === "undefined" ? null : localStorage;
  } catch {
    return null;
  }
}

function isPendingStop(value: unknown): value is PendingStop {
  const stop = value as PendingStop | null;
  return typeof stop?.meetingId === "string" && typeof stop.at === "number";
}

export function readPendingStops(store: KeyValueStore | null = browserStore()): PendingStop[] {
  try {
    const parsed: unknown = JSON.parse(store?.getItem(PENDING_STOPS_KEY) ?? "[]");
    return Array.isArray(parsed) ? parsed.filter(isPendingStop) : [];
  } catch {
    return [];
  }
}

function write(stops: PendingStop[], store: KeyValueStore | null): void {
  try {
    store?.setItem(PENDING_STOPS_KEY, JSON.stringify(stops));
  } catch {}
}

export function rememberStop(meetingId: string, now: number, store: KeyValueStore | null = browserStore()): void {
  write([...readPendingStops(store).filter((stop) => stop.meetingId !== meetingId), { meetingId, at: now }], store);
}

function isAnswered(status: number | null): boolean {
  return status !== null && status < 500 && status !== 401 && status !== 408 && status !== 429;
}

export async function settlePendingStops(tools: StopTools, store: KeyValueStore | null = browserStore()): Promise<string[]> {
  const settled: string[] = [];
  for (const { meetingId, at } of readPendingStops(store)) {
    if (tools.now - at < SERVER_CLOSES_AFTER_MS) {
      if ((await tools.waitingParts(meetingId)) > 0) continue;
      if (!isAnswered(await tools.stop(meetingId))) continue;
    }
    settled.push(meetingId);
  }
  if (settled.length > 0) write(readPendingStops(store).filter((stop) => !settled.includes(stop.meetingId)), store);
  return settled;
}
