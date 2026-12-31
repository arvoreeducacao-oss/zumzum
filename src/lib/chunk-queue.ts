export type QueuedChunk = {
  id: number;
  meetingId: string;
  source: "mic" | "tab";
  at: number;
  durationMs?: number;
  mime: string;
  blob: Blob;
};

const DATABASE_NAME = "aveia";
const STORE_NAME = "chunks";

let memoryFallback: QueuedChunk[] = [];
let memorySequence = 1;

function openDatabase(): Promise<IDBDatabase | null> {
  return new Promise((resolve) => {
    if (typeof indexedDB === "undefined") {
      resolve(null);
      return;
    }
    const request = indexedDB.open(DATABASE_NAME, 1);
    request.onupgradeneeded = () => {
      request.result.createObjectStore(STORE_NAME, { keyPath: "id", autoIncrement: true });
    };
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => resolve(null);
    request.onblocked = () => resolve(null);
  });
}

function runRequest<Result>(request: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
  });
}

export async function enqueueChunk(chunk: Omit<QueuedChunk, "id">): Promise<void> {
  const database = await openDatabase();
  if (!database) {
    memoryFallback.push({ ...chunk, id: memorySequence++ });
    return;
  }
  try {
    await runRequest(database.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).add(chunk));
  } catch {
    memoryFallback.push({ ...chunk, id: memorySequence++ });
  } finally {
    database.close();
  }
}

export async function listQueuedChunks(): Promise<QueuedChunk[]> {
  const database = await openDatabase();
  if (!database) return [...memoryFallback];
  try {
    const stored = (await runRequest(database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll())) as QueuedChunk[];
    return [...stored, ...memoryFallback];
  } catch {
    return [...memoryFallback];
  } finally {
    database.close();
  }
}

export async function removeQueuedChunk(chunk: QueuedChunk): Promise<void> {
  const before = memoryFallback.length;
  memoryFallback = memoryFallback.filter((queued) => queued !== chunk && !(queued.id === chunk.id && queued.at === chunk.at && queued.meetingId === chunk.meetingId && queued.blob === chunk.blob));
  if (memoryFallback.length !== before) return;
  const database = await openDatabase();
  if (!database) return;
  try {
    await runRequest(database.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).delete(chunk.id));
  } catch {
  } finally {
    database.close();
  }
}

const PERMANENT_FAILURE_STATUSES = new Set([400, 404, 413]);

let flushing: Promise<number> | null = null;

export type ChunkHeard = (chunk: QueuedChunk, heard: boolean) => void;

async function tellWhatWasHeard(chunk: QueuedChunk, response: Response, onHeard: ChunkHeard): Promise<void> {
  const answer: unknown = await response.json().catch(() => null);
  if (answer && typeof answer === "object" && "heard" in answer && typeof answer.heard === "boolean") onHeard(chunk, answer.heard);
}

async function flushOnce(onHeard?: ChunkHeard): Promise<number> {
  const queued = await listQueuedChunks();
  let remaining = queued.length;
  for (const chunk of queued) {
    let response: Response;
    try {
      const duration = typeof chunk.durationMs === "number" && chunk.durationMs > 0 ? `&ms=${Math.round(chunk.durationMs)}` : "";
      response = await fetch(`/api/meetings/${chunk.meetingId}/chunk?source=${chunk.source}&at=${chunk.at}${duration}`, {
        method: "POST",
        headers: { "content-type": chunk.mime.startsWith("audio/") ? chunk.mime : "audio/webm" },
        body: chunk.blob,
        credentials: "same-origin",
      });
    } catch {
      break;
    }
    if (response.ok || PERMANENT_FAILURE_STATUSES.has(response.status)) {
      await removeQueuedChunk(chunk);
      remaining -= 1;
      if (response.ok && onHeard) await tellWhatWasHeard(chunk, response, onHeard);
      continue;
    }
    break;
  }
  return remaining;
}

export function flushChunkQueue(onHeard?: ChunkHeard): Promise<number> {
  if (!flushing) {
    flushing = flushOnce(onHeard).finally(() => {
      flushing = null;
    });
  }
  return flushing;
}
