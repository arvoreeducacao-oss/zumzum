"use client";

import { useEffect, useRef } from "react";

type CloseWatcher = { onclose: (() => void) | null; destroy: () => void };

type WindowWithWatcher = { CloseWatcher?: new () => CloseWatcher };

export function useCloseOnBack(onBack: () => void, active = true): void {
  const backRef = useRef(onBack);

  useEffect(() => {
    backRef.current = onBack;
  }, [onBack]);

  useEffect(() => {
    const Watcher = (window as unknown as WindowWithWatcher).CloseWatcher;
    if (!active || !Watcher) return;
    let watcher: CloseWatcher | null = null;
    const watch = () => {
      watcher = new Watcher();
      watcher.onclose = () => {
        watch();
        backRef.current();
      };
    };
    watch();
    return () => watcher?.destroy();
  }, [active]);
}
