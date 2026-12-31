"use client";

import { useEffect, useMemo, useState } from "react";
import { api } from "@/lib/client-api";
import { opensOnlyWithKey, type PhoneRow } from "@/lib/phone-row";
import { type Found, type FoundHit, findInSealed, gatherFound, type SearchAnswer } from "@/lib/phone-search";
import { normalizeSearchQuery } from "@/lib/search-text";
import { useBrowserKeys } from "../../BrowserKeys";
import { useSealedPreviews } from "../SealedPreviews";

const TYPING_PAUSE_MS = 250;

type Settled = { account: string; query: string; answer: SearchAnswer | null; failed: boolean };

export type MeetingSearch = { query: string; found: Found | null; pending: boolean; failed: boolean; retry: () => void };

let lastSettled: Settled | null = null;

export function useMeetingSearch(account: string, text: string, rows: PhoneRow[], warm: boolean): MeetingSearch {
  const query = normalizeSearchQuery(text);
  const { state } = useBrowserKeys();
  const asksServer = useMemo(() => rows.some((row) => !row.sealed), [rows]);
  const [settled, setSettled] = useState<Settled | null>(() => (lastSettled?.account === account && lastSettled.query === query ? lastSettled : null));
  const [attempt, setAttempt] = useState(0);
  const sealedIds = useMemo(() => rows.filter(opensOnlyWithKey).map((row) => row.id), [rows]);
  const linked = state.kind === "linked";
  const { previews, retry: retryPreviews } = useSealedPreviews(sealedIds, linked && (warm || query !== ""));

  useEffect(() => {
    if (!query) return;
    let live = true;
    const settle = (next: Settled) => {
      if (!live) return;
      lastSettled = next;
      setSettled(next);
    };
    const timer = setTimeout(
      () => {
        if (!asksServer) return settle({ account, query, answer: null, failed: false });
        api<SearchAnswer>(`/api/search?all=1&q=${encodeURIComponent(query)}`).then(
          (answer) => settle({ account, query, answer, failed: false }),
          () => settle({ account, query, answer: null, failed: true }),
        );
      },
      asksServer ? TYPING_PAUSE_MS : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [account, query, asksServer, attempt]);

  const current = settled && settled.account === account && query && (settled.query.startsWith(query) || query.startsWith(settled.query)) ? settled : null;
  const sealed = useMemo(() => {
    const hits = new Map<string, FoundHit>();
    if (!current) return hits;
    for (const row of rows) {
      if (!row.sealed) continue;
      const preview = previews.get(row.id);
      const readable = state.kind === "off" || !opensOnlyWithKey(row) || preview?.state === "open" || preview?.state === "locked";
      const hit = readable ? findInSealed(row.title, preview?.state === "open" ? preview.preview : null, current.query) : null;
      if (hit) hits.set(row.id, hit);
    }
    return hits;
  }, [current, rows, previews, state.kind]);
  const found = useMemo(() => (current ? gatherFound(rows, current.answer, sealed, current.query) : null), [rows, current, sealed]);
  const states = linked ? [...previews.values()].map((preview) => preview.state) : [];

  return {
    query,
    found,
    pending: query !== "" && (settled?.query !== query || states.includes("opening")),
    failed: Boolean(current?.failed) || states.includes("failed"),
    retry: () => {
      setAttempt((count) => count + 1);
      retryPreviews();
    },
  };
}
