"use client";

import { useSyncExternalStore } from "react";

let offlineSince: number | null = null;
const listeners = new Set<() => void>();

function follow(): void {
  offlineSince = navigator.onLine ? null : (offlineSince ?? Date.now());
  for (const notify of listeners) notify();
}

function subscribe(notify: () => void): () => void {
  if (listeners.size === 0) {
    window.addEventListener("online", follow);
    window.addEventListener("offline", follow);
  }
  listeners.add(notify);
  return () => {
    listeners.delete(notify);
    if (listeners.size > 0) return;
    window.removeEventListener("online", follow);
    window.removeEventListener("offline", follow);
  };
}

function current(): number | null {
  if (navigator.onLine) offlineSince = null;
  else offlineSince ??= Date.now();
  return offlineSince;
}

export function useOfflineSince(): number | null {
  return useSyncExternalStore(subscribe, current, () => null);
}
