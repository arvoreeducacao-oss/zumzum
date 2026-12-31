"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client-api";
import type { ClientPerson } from "./meeting-types";

const SEARCH_DELAY_MS = 250;
const SEARCH_MIN_CHARS = 2;

type Found = { term: string; people: ClientPerson[] };

const NOTHING: Found = { term: "", people: [] };

export function usePeopleSearch(query: string, enabled = true): { term: string; settled: boolean; people: ClientPerson[] } {
  const [found, setFound] = useState<Found>(NOTHING);
  const term = query.trim();
  const searching = enabled && term.length >= SEARCH_MIN_CHARS;
  useEffect(() => {
    if (!searching) return;
    let cancelled = false;
    const timer = setTimeout(() => {
      api<{ people: ClientPerson[] }>(`/api/people?q=${encodeURIComponent(term)}`)
        .then((result) => {
          if (!cancelled) setFound({ term, people: result.people });
        })
        .catch(() => {
          if (!cancelled) setFound({ term, people: [] });
        });
    }, SEARCH_DELAY_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [term, searching]);
  const settled = searching && found.term === term;
  return { term, settled, people: settled ? found.people : [] };
}
