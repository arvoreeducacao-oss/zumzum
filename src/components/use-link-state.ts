"use client";

import { useSyncExternalStore } from "react";
import { linkFragment } from "@/lib/sealed-view";

export type LinkState = { kind: "reading" } | { kind: "key"; fragment: string } | { kind: "old"; pageUrl: string };

function onHashChange(notify: () => void): () => void {
  window.addEventListener("hashchange", notify);
  return () => window.removeEventListener("hashchange", notify);
}

export function useLinkState(): LinkState {
  const hash = useSyncExternalStore(
    onHashChange,
    () => window.location.hash,
    () => null,
  );
  if (hash === null) return { kind: "reading" };
  const fragment = linkFragment(hash);
  return fragment ? { kind: "key", fragment } : { kind: "old", pageUrl: `${window.location.origin}${window.location.pathname}` };
}
