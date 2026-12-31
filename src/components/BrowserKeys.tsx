"use client";

import { createContext, type ReactNode, useCallback, useContext, useEffect, useMemo, useState, useSyncExternalStore } from "react";
import { BrowserUnlinked, forgetThisBrowser, lockBrowser, openTitles, unlockBrowser, type BrowserKeys } from "@/lib/browser-session";

export type BrowserKeyState = { kind: "off" } | { kind: "checking" } | { kind: "unlinked" } | { kind: "linked"; keys: BrowserKeys } | { kind: "failed" };

type TitleStore = { read: (id: string) => string | null | undefined; want: (id: string) => void; subscribe: (notify: () => void) => () => void };

export type LinkedPlace = "navegador" | "celular";

type BrowserKeyContext = { state: BrowserKeyState; email: string; place: LinkedPlace; toolsApp: boolean; titles: TitleStore; reload: () => void; dropped: () => void };

const Context = createContext<BrowserKeyContext | null>(null);

class SealedTitles implements TitleStore {
  private keys: BrowserKeys | null = null;
  private unlinked: () => void = () => undefined;
  private readonly titles = new Map<string, string | null>();
  private readonly wanted = new Set<string>();
  private readonly listeners = new Set<() => void>();
  private scheduled = false;

  hold(keys: BrowserKeys | null): void {
    this.keys = keys;
  }

  held(): BrowserKeys | null {
    return this.keys;
  }

  onUnlinked(handler: () => void): void {
    this.unlinked = handler;
  }

  read = (id: string): string | null | undefined => this.titles.get(id);

  want = (id: string): void => {
    if (this.titles.has(id) || this.wanted.has(id)) return;
    this.wanted.add(id);
    if (this.scheduled) return;
    this.scheduled = true;
    setTimeout(() => void this.flush(), 0);
  };

  subscribe = (notify: () => void): (() => void) => {
    this.listeners.add(notify);
    return () => this.listeners.delete(notify);
  };

  private async flush(): Promise<void> {
    this.scheduled = false;
    const keys = this.keys;
    const ids = [...this.wanted];
    this.wanted.clear();
    if (!keys || ids.length === 0) return;
    try {
      for (const [id, title] of await openTitles(keys, ids)) this.titles.set(id, title);
    } catch (error) {
      for (const id of ids) this.titles.set(id, null);
      if (error instanceof BrowserUnlinked) this.unlinked();
    }
    for (const notify of this.listeners) notify();
  }
}

export function BrowserKeysProvider({ email, endToEnd, phone, toolsApp, children }: { email: string; endToEnd: boolean; phone: boolean; toolsApp: boolean; children: ReactNode }) {
  const [state, setState] = useState<BrowserKeyState>(endToEnd ? { kind: "checking" } : { kind: "off" });
  const [attempt, setAttempt] = useState(0);
  const [titles] = useState(() => new SealedTitles());
  const dropped = useCallback(() => {
    const keys = titles.held();
    if (keys) lockBrowser(keys);
    titles.hold(null);
    setState({ kind: "unlinked" });
  }, [titles]);
  useEffect(() => {
    titles.onUnlinked(dropped);
  }, [titles, dropped]);
  useEffect(() => {
    if (!endToEnd) return;
    let live = true;
    unlockBrowser(email).then(
      (keys) => {
        if (!live) {
          if (keys) lockBrowser(keys);
          return;
        }
        titles.hold(keys);
        setState(keys ? { kind: "linked", keys } : { kind: "unlinked" });
      },
      (error: unknown) => {
        if (live) setState(error instanceof BrowserUnlinked ? { kind: "unlinked" } : { kind: "failed" });
      },
    );
    return () => {
      live = false;
      const keys = titles.held();
      if (keys) lockBrowser(keys);
      titles.hold(null);
    };
  }, [email, endToEnd, attempt, titles]);
  const reload = useCallback(() => {
    setState({ kind: "checking" });
    setAttempt((value) => value + 1);
  }, []);
  const place: LinkedPlace = phone ? "celular" : "navegador";
  const value = useMemo(() => ({ state, email, place, toolsApp, titles, reload, dropped }), [state, email, place, toolsApp, titles, reload, dropped]);
  return <Context.Provider value={value}>{children}</Context.Provider>;
}

export function useBrowserKeys(): BrowserKeyContext {
  const context = useContext(Context);
  if (!context) throw new Error("BrowserKeysProvider is missing");
  return context;
}

export function useSealedTitle(id: string): string | null | undefined {
  const { state, titles } = useBrowserKeys();
  const linked = state.kind === "linked";
  useEffect(() => {
    if (linked) titles.want(id);
  }, [linked, titles, id]);
  return useSyncExternalStore(
    titles.subscribe,
    () => (linked ? titles.read(id) : null),
    () => null,
  );
}

export function useLogout(href: string): (event: { preventDefault: () => void }) => void {
  const context = useContext(Context);
  const email = context?.email ?? "";
  const active = context !== null && context.state.kind !== "off";
  return useCallback(
    (event) => {
      if (!active) return;
      event.preventDefault();
      void forgetThisBrowser(email).finally(() => window.location.assign(href));
    },
    [active, email, href],
  );
}
