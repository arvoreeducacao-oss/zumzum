"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { shortDayLabel } from "@/lib/format";
import type { MeetingSource } from "@/lib/meetings";
import { Highlight } from "./Highlight";
import { SearchIcon } from "./icons";
import { MeetingSourceIcon } from "./MeetingSourceIcon";

type QuickResult = { id: string; title: string; startedAt: string; source: MeetingSource; snippet: string; speaker: string };
type QuickGroup = { match: string; label: string; results: QuickResult[] };
type QuickSearchResponse = { query: string; total: number; limited: boolean; groups: QuickGroup[] };

const TYPING_PAUSE_MS = 150;

function resultsPageHref(query: string): string {
  return `/?q=${encodeURIComponent(query)}`;
}

function seeAllLabel(query: string, total: number | null, limited: boolean): string {
  if (total === null) return `Ver todos os resultados de “${query}”`;
  if (limited) return `Ver mais de ${total} resultados de “${query}”`;
  return total === 1 ? `Ver o resultado de “${query}”` : `Ver os ${total} resultados de “${query}”`;
}

export function QuickSearch({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const inputRef = useRef<HTMLInputElement>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const [query, setQuery] = useState("");
  const [response, setResponse] = useState<QuickSearchResponse | null>(null);
  const [failedQuery, setFailedQuery] = useState("");
  const [active, setActive] = useState(0);
  const idPrefix = useId();
  const trimmed = query.trim();

  useEffect(() => {
    const opener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    inputRef.current?.focus();
    return () => opener?.focus();
  }, []);

  useEffect(() => {
    if (!trimmed) return;
    const controller = new AbortController();
    const timer = window.setTimeout(async () => {
      try {
        const reply = await fetch(`/api/search?q=${encodeURIComponent(trimmed)}`, { signal: controller.signal });
        if (!reply.ok) throw new Error(`search ${reply.status}`);
        setResponse((await reply.json()) as QuickSearchResponse);
        setFailedQuery("");
      } catch {
        if (!controller.signal.aborted) setFailedQuery(trimmed);
      }
    }, TYPING_PAUSE_MS);
    return () => {
      controller.abort();
      window.clearTimeout(timer);
    };
  }, [trimmed]);

  useEffect(() => {
    listRef.current?.querySelector('[aria-selected="true"]')?.scrollIntoView({ block: "nearest" });
  }, [active]);

  const current = response && response.query === trimmed ? response : null;
  const shown = trimmed ? (current ?? response) : null;
  const nothingFound = current !== null && current.total === 0;
  const failed = failedQuery !== "" && failedQuery === trimmed && current === null;
  const listed = shown && !nothingFound && !failed ? shown : null;
  const results = listed ? listed.groups.flatMap((group) => group.results) : [];
  const hrefs = trimmed && !nothingFound ? [resultsPageHref(trimmed), ...results.map((result) => `/n/${result.id}`)] : [];
  const activeIndex = Math.min(active, Math.max(hrefs.length - 1, 0));
  const optionId = (index: number) => `${idPrefix}-option-${index}`;
  const now = new Date();

  function open(href: string) {
    onClose();
    router.push(href);
  }

  function onKeyDown(event: React.KeyboardEvent) {
    if (event.key === "Escape") {
      event.preventDefault();
      onClose();
      return;
    }
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (hrefs.length === 0) return;
      const step = event.key === "ArrowDown" ? 1 : -1;
      const last = hrefs.length - 1;
      setActive((value) => Math.min(Math.max(Math.min(value, last) + step, 0), last));
      return;
    }
    const href = hrefs[activeIndex];
    if (event.key === "Enter" && event.target === inputRef.current && href) {
      event.preventDefault();
      open(href);
    }
  }

  let resultIndex = 0;

  return createPortal(
    <div className="spot-scrim" onMouseDown={onClose}>
      <div className="spot" role="dialog" aria-modal="true" aria-label="Busca rápida" data-el="busca-rapida" onMouseDown={(event) => event.stopPropagation()} onKeyDown={onKeyDown}>
        <div className="spot-in" data-el="campo-busca">
          <SearchIcon size={20} />
          <input
            ref={inputRef}
            type="search"
            role="combobox"
            aria-label="Buscar em notas e transcrições"
            aria-expanded={hrefs.length > 0}
            aria-controls={`${idPrefix}-list`}
            aria-activedescendant={hrefs.length > 0 ? optionId(activeIndex) : undefined}
            aria-autocomplete="list"
            placeholder="Buscar em notas e transcrições"
            maxLength={200}
            autoComplete="off"
            value={query}
            onChange={(event) => {
              setQuery(event.target.value);
              setActive(0);
            }}
          />
          <span className="kbd-key hide-mobile" aria-hidden="true">
            esc
          </span>
        </div>
        {trimmed ? (
          <div className="spot-res" id={`${idPrefix}-list`} role="listbox" aria-label="Resultados" ref={listRef}>
            {nothingFound ? (
              <p className="spot-note" data-el="busca-vazia">
                Nada encontrado para “{trimmed}”. Tente outras palavras ou um nome de pessoa.
              </p>
            ) : (
              <div className="spot-gr">
                <Link
                  href={resultsPageHref(trimmed)}
                  id={optionId(0)}
                  role="option"
                  aria-selected={activeIndex === 0}
                  className={activeIndex === 0 ? "spot-it all on" : "spot-it all"}
                  data-el="buscar-tudo"
                  onMouseMove={() => setActive(0)}
                  onClick={onClose}
                >
                  <SearchIcon size={16} />
                  <span className="tx">{seeAllLabel(trimmed, current ? current.total : null, current?.limited ?? false)}</span>
                  <span className="kbd-key hide-mobile" aria-hidden="true">
                    ↵
                  </span>
                </Link>
              </div>
            )}
            {failed ? <p className="spot-note">A busca não respondeu. Aperte Enter para abrir a página de busca.</p> : null}
            {listed
              ? listed.groups.map((group) => (
                  <div className="spot-gr" key={group.match} role="group" aria-label={group.label}>
                    <div className="cap" aria-hidden="true">
                      {group.label}
                    </div>
                    {group.results.map((result) => {
                      resultIndex += 1;
                      const index = resultIndex;
                      return (
                        <Link
                          key={result.id}
                          href={`/n/${result.id}`}
                          id={optionId(index)}
                          role="option"
                          aria-selected={activeIndex === index}
                          className={activeIndex === index ? "spot-it on" : "spot-it"}
                          data-el={`resultado-${group.match}`}
                          onMouseMove={() => setActive(index)}
                          onClick={onClose}
                        >
                          <MeetingSourceIcon source={result.source} />
                          <span className="tx">
                            <span className="tt">
                              <Highlight text={result.title} query={listed.query} />
                            </span>
                            {result.snippet ? (
                              <span className="sn">
                                {result.speaker ? `${result.speaker}: ` : ""}
                                <Highlight text={result.snippet} query={listed.query} />
                              </span>
                            ) : null}
                          </span>
                          <span className="dt">{shortDayLabel(result.startedAt, now)}</span>
                        </Link>
                      );
                    })}
                  </div>
                ))
              : null}
          </div>
        ) : null}
        <div className="spot-ft hide-mobile" aria-hidden="true">
          <span>
            <span className="kbd-key">↑</span>
            <span className="kbd-key">↓</span> escolher
          </span>
          <span>
            <span className="kbd-key">↵</span> abrir
          </span>
          <span>
            <span className="kbd-key">esc</span> fechar
          </span>
        </div>
      </div>
    </div>,
    document.body,
  );
}
