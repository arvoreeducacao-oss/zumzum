"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { BrowserUnlinked, type BrowserKeys, MAX_PREVIEWS_PER_CALL, openPreviews } from "@/lib/browser-session";
import type { SealedPreview } from "@/lib/sealed-open";
import { useBrowserKeys } from "../BrowserKeys";

export type PreviewState = { state: "opening" } | { state: "open"; preview: SealedPreview } | { state: "locked" } | { state: "failed" };

const OPENING: PreviewState = { state: "opening" };
const LOCKED: PreviewState = { state: "locked" };
const FAILED: PreviewState = { state: "failed" };

class PreviewStore {
  private readonly known = new Map<string, PreviewState>();
  private readonly wanted = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private busy = false;
  private dropped: () => void = () => undefined;
  private keys: BrowserKeys | null = null;
  private changes = 0;

  hold(keys: BrowserKeys | null, dropped: () => void): void {
    if (this.keys !== keys) this.known.clear();
    this.keys = keys;
    this.dropped = dropped;
    if (keys) this.schedule();
  }

  version = (): number => this.changes;

  read = (id: string): PreviewState => this.known.get(id) ?? OPENING;

  want = (id: string): void => {
    const state = this.known.get(id)?.state;
    if (state === "open" || state === "locked" || this.wanted.has(id)) return;
    this.wanted.add(id);
    this.schedule();
  };

  retry = (): void => {
    for (const [id, value] of this.known) if (value.state === "failed") this.wanted.add(id);
    this.schedule();
  };

  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };

  private schedule(): void {
    if (this.busy || this.wanted.size === 0 || !this.keys) return;
    this.busy = true;
    setTimeout(() => void this.run(), 0);
  }

  private async run(): Promise<void> {
    while (this.wanted.size > 0 && this.keys) {
      const keys = this.keys;
      const ids = [...this.wanted].slice(0, MAX_PREVIEWS_PER_CALL);
      for (const id of ids) this.wanted.delete(id);
      try {
        const previews = await openPreviews(keys, ids);
        if (this.keys !== keys) continue;
        for (const [id, preview] of previews) this.known.set(id, preview ? { state: "open", preview } : LOCKED);
      } catch (error) {
        for (const id of ids) this.known.set(id, FAILED);
        if (error instanceof BrowserUnlinked) this.dropped();
      }
      this.changes += 1;
      for (const notify of this.listeners) notify();
    }
    this.busy = false;
  }
}

const PreviewContext = createContext<PreviewStore | null>(null);

export function SealedPreviewsProvider({ children }: { children: ReactNode }) {
  const { state, dropped } = useBrowserKeys();
  const [store] = useState(() => new PreviewStore());
  const keys = state.kind === "linked" ? state.keys : null;
  useEffect(() => {
    store.hold(keys, dropped);
  }, [store, keys, dropped]);
  useEffect(() => {
    window.addEventListener("online", store.retry);
    return () => window.removeEventListener("online", store.retry);
  }, [store]);
  return <PreviewContext.Provider value={store}>{children}</PreviewContext.Provider>;
}

function usePreviewStore(): PreviewStore {
  const store = useContext(PreviewContext);
  if (!store) throw new Error("SealedPreviewsProvider is missing");
  return store;
}

export function useSealedPreview(id: string, wanted: boolean): PreviewState {
  const store = usePreviewStore();
  useEffect(() => {
    if (wanted) store.want(id);
  }, [store, id, wanted]);
  const read = useCallback(() => store.read(id), [store, id]);
  return useSyncExternalStore(store.subscribe, read, () => OPENING);
}

const never = () => 0;

export function useSealedPreviews(ids: string[], wanted: boolean): { previews: ReadonlyMap<string, PreviewState>; retry: () => void } {
  const store = usePreviewStore();
  const version = useSyncExternalStore(store.subscribe, store.version, never);
  useEffect(() => {
    if (wanted) for (const id of ids) store.want(id);
  }, [store, ids, wanted]);
  const previews = useMemo(() => new Map(version >= 0 ? ids.map((id) => [id, store.read(id)]) : []), [store, ids, version]);
  return { previews, retry: store.retry };
}
