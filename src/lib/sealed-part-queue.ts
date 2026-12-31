import type { WebPartKind, WebPartSource } from "./web-seal";

export type QueuedSealedPart = {
  id: number;
  meetingId: string;
  kind: WebPartKind;
  source: WebPartSource;
  seq: number;
  keyVersion: number;
  sealed: Blob;
};

const DATABASE_NAME = "zumzum-sealed";
const STORE_NAME = "parts";
const PERMANENT_FAILURE_STATUSES = new Set([400, 403, 404, 409, 413]);

let memoryFallback: QueuedSealedPart[] = [];
let memorySequence = 1;
let flushing: Promise<number> | null = null;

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

export async function enqueueSealedPart(part: Omit<QueuedSealedPart, "id">): Promise<void> {
  const database = await openDatabase();
  if (!database) {
    memoryFallback.push({ ...part, id: memorySequence++ });
    return;
  }
  try {
    await runRequest(database.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).add(part));
  } catch {
    memoryFallback.push({ ...part, id: memorySequence++ });
  } finally {
    database.close();
  }
}

export async function listSealedParts(): Promise<QueuedSealedPart[]> {
  const database = await openDatabase();
  if (!database) return [...memoryFallback];
  try {
    const stored = (await runRequest(database.transaction(STORE_NAME, "readonly").objectStore(STORE_NAME).getAll())) as QueuedSealedPart[];
    return [...stored, ...memoryFallback];
  } catch {
    return [...memoryFallback];
  } finally {
    database.close();
  }
}

async function removeSealedPart(part: QueuedSealedPart): Promise<void> {
  const before = memoryFallback.length;
  memoryFallback = memoryFallback.filter((queued) => queued !== part);
  if (memoryFallback.length !== before) return;
  const database = await openDatabase();
  if (!database) return;
  try {
    await runRequest(database.transaction(STORE_NAME, "readwrite").objectStore(STORE_NAME).delete(part.id));
  } catch {
  } finally {
    database.close();
  }
}

export function sealedPartUrl(part: Pick<QueuedSealedPart, "meetingId" | "kind" | "source" | "seq" | "keyVersion">): string {
  return `/api/meetings/${encodeURIComponent(part.meetingId)}/sealed/${part.kind}/${part.seq}?source=${part.source}&keyVersion=${part.keyVersion}`;
}

async function flushOnce(): Promise<number> {
  const queued = await listSealedParts();
  let remaining = queued.length;
  for (const part of queued) {
    let response: Response;
    try {
      response = await fetch(sealedPartUrl(part), {
        method: "PUT",
        headers: { "content-type": "application/octet-stream" },
        body: part.sealed,
        credentials: "same-origin",
      });
    } catch {
      break;
    }
    if (response.ok || PERMANENT_FAILURE_STATUSES.has(response.status)) {
      await removeSealedPart(part);
      remaining -= 1;
      continue;
    }
    break;
  }
  return remaining;
}

export function flushSealedParts(): Promise<number> {
  if (!flushing) {
    flushing = flushOnce().finally(() => {
      flushing = null;
    });
  }
  return flushing;
}
