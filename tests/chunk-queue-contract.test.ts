import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

type Row = Record<string, unknown>;
type FakeStore = { options: unknown; rows: Map<number, Row>; next: number };
type FakeRequest<Result> = { result?: Result; error?: unknown; onsuccess?: () => void; onerror?: () => void; onupgradeneeded?: () => void; onblocked?: () => void };

function fakeIndexedDb() {
  const opened: Array<{ name: string; version: number }> = [];
  const databases = new Map<string, { version: number; stores: Map<string, FakeStore> }>();

  function request<Result>(run: () => Result): FakeRequest<Result> {
    const pending: FakeRequest<Result> = {};
    queueMicrotask(() => {
      try {
        pending.result = run();
        pending.onsuccess?.();
      } catch (error) {
        pending.error = error;
        pending.onerror?.();
      }
    });
    return pending;
  }

  const factory = {
    open(name: string, version: number) {
      opened.push({ name, version });
      const pending: FakeRequest<unknown> = {};
      queueMicrotask(() => {
        const existing = databases.get(name);
        const database = existing ?? { version: 0, stores: new Map<string, FakeStore>() };
        databases.set(name, database);
        pending.result = {
          createObjectStore(storeName: string, options: unknown) {
            database.stores.set(storeName, { options, rows: new Map(), next: 1 });
          },
          transaction(storeName: string) {
            const store = database.stores.get(storeName);
            if (!store) throw new Error(`NotFoundError: ${storeName}`);
            return {
              objectStore: () => ({
                add: (value: Row) =>
                  request(() => {
                    const id = store.next++;
                    store.rows.set(id, { ...value, id });
                    return id;
                  }),
                getAll: () => request(() => [...store.rows.values()]),
                delete: (key: number) => request(() => void store.rows.delete(key)),
              }),
            };
          },
          close() {},
        };
        if (database.version < version) {
          database.version = version;
          pending.onupgradeneeded?.();
        }
        pending.onsuccess?.();
      });
      return pending;
    },
  };

  function seed(name: string, storeName: string, rows: Row[]) {
    const store: FakeStore = { options: { keyPath: "id", autoIncrement: true }, rows: new Map(), next: 1 };
    for (const row of rows) store.rows.set(store.next, { ...row, id: store.next++ });
    databases.set(name, { version: 1, stores: new Map([[storeName, store]]) });
  }

  return { factory, opened, databases, seed };
}

const AT = 1_760_000_000_000;

async function loadQueue() {
  vi.resetModules();
  return import("@/lib/chunk-queue");
}

describe("the browser chunk queue keeps its contract with pages already open", () => {
  let idb: ReturnType<typeof fakeIndexedDb>;
  let fetchMock: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    idb = fakeIndexedDb();
    fetchMock = vi.fn();
    vi.stubGlobal("indexedDB", idb.factory);
    vi.stubGlobal("fetch", fetchMock);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("uses the aveia database at version 1 with the chunks store keyed by an auto-increment id", async () => {
    const queue = await loadQueue();
    await queue.enqueueChunk({ meetingId: "m1", source: "mic", at: AT, durationMs: 30_000, mime: "audio/webm", blob: new Blob([new Uint8Array([1])]) });

    expect(idb.opened[0]).toEqual({ name: "aveia", version: 1 });
    expect([...idb.databases.get("aveia")!.stores.keys()]).toEqual(["chunks"]);
    expect(idb.databases.get("aveia")!.stores.get("chunks")!.options).toEqual({ keyPath: "id", autoIncrement: true });
  });

  it("stores each chunk with the fields an older page reads back", async () => {
    const queue = await loadQueue();
    await queue.enqueueChunk({ meetingId: "m1", source: "tab", at: AT, durationMs: 30_000, mime: "audio/webm", blob: new Blob([new Uint8Array([1])]) });

    const [stored] = await queue.listQueuedChunks();
    expect(Object.keys(stored!).sort()).toEqual(["at", "blob", "durationMs", "id", "meetingId", "mime", "source"]);
  });

  it("sends a chunk queued by an older page to the same route, with source, at and ms", async () => {
    const blob = new Blob([new Uint8Array([1, 2, 3])], { type: "audio/webm" });
    idb.seed("aveia", "chunks", [{ meetingId: "m1", source: "mic", at: AT, durationMs: 30_000, mime: "audio/webm;codecs=opus", blob }]);
    fetchMock.mockResolvedValue(new Response(JSON.stringify({ status: "transcribed" }), { status: 200 }));
    const queue = await loadQueue();

    expect(await queue.flushChunkQueue()).toBe(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe(`/api/meetings/m1/chunk?source=mic&at=${AT}&ms=30000`);
    expect(init).toMatchObject({ method: "POST", headers: { "content-type": "audio/webm;codecs=opus" }, body: blob, credentials: "same-origin" });
    expect(await queue.listQueuedChunks()).toEqual([]);
  });

  it("keeps the chunk when the server is restarting or the network drops", async () => {
    idb.seed("aveia", "chunks", [{ meetingId: "m1", source: "mic", at: AT, mime: "audio/webm", blob: new Blob([new Uint8Array([1])]) }]);
    const queue = await loadQueue();

    fetchMock.mockResolvedValueOnce(new Response(null, { status: 502 }));
    expect(await queue.flushChunkQueue()).toBe(1);
    fetchMock.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    expect(await queue.flushChunkQueue()).toBe(1);
    fetchMock.mockResolvedValueOnce(new Response(null, { status: 401 }));
    expect(await queue.flushChunkQueue()).toBe(1);
    expect(await queue.listQueuedChunks()).toHaveLength(1);
  });

  it.each([400, 404, 413])("drops a chunk the server refused for good with %i", async (status) => {
    idb.seed("aveia", "chunks", [{ meetingId: "m1", source: "mic", at: AT, mime: "audio/webm", blob: new Blob([new Uint8Array([1])]) }]);
    fetchMock.mockResolvedValue(new Response(null, { status }));
    const queue = await loadQueue();

    expect(await queue.flushChunkQueue()).toBe(0);
    expect(await queue.listQueuedChunks()).toEqual([]);
  });
});
