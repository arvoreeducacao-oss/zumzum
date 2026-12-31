"use client";

import { useSearchParams } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { haptic } from "@/lib/haptics";
import { opensOnlyWithKey, type PhoneRow } from "@/lib/phone-row";
import { inScope, QUERY_PARAM, SCOPE_PARAM, type SearchScope, searchScopeFrom } from "@/lib/phone-search";
import { useBrowserKeys } from "../../BrowserKeys";
import { useAskTurns, useRecipes } from "../../use-ask";
import { KeyLine } from "../KeyLine";
import { AskScreen } from "../note/AskScreen";
import { OfflineLine } from "../OfflineLine";
import { PhoneMeetings } from "../PhoneMeetings";
import { useAskView } from "../use-ask-view";
import { useFreshOnReturn } from "../use-back";
import { SearchField } from "./SearchField";
import { SearchFound } from "./SearchFound";
import { SearchShelves, type Shelf, type TeamShelves } from "./SearchShelves";
import { useMeetingSearch } from "./use-meeting-search";

const URL_PAUSE_MS = 300;
const SCOPE_LABELS: Record<SearchScope, string> = { all: "Todas", mine: "Minhas", shared: "Compartilhadas" };
const SCOPE_EMPTY: Record<Exclude<SearchScope, "all">, { title: string; text: string }> = {
  mine: { title: "Nenhuma reunião sua ainda", text: "A primeira que você gravar aparece aqui." },
  shared: { title: "Nenhuma reunião compartilhada", text: "As que compartilharem com você aparecem aqui." },
};
const WEEK_QUESTIONS = ["O que ficou para mim nesta semana?", "O que foi decidido nesta semana?"].map((prompt) => ({ id: prompt, title: prompt, prompt }));

function writeParam(name: string, value: string): void {
  const url = new URL(window.location.href);
  if ((url.searchParams.get(name) ?? "") === value) return;
  if (value) url.searchParams.set(name, value);
  else url.searchParams.delete(name);
  window.history.replaceState(null, "", `${url.pathname}${url.search}`);
}

function ScopeChips({ current, sharedCount, onChange }: { current: SearchScope; sharedCount: number; onChange: (scope: SearchScope) => void }) {
  return (
    <div className="ph-chips scopes" role="group" aria-label="De quem">
      {(["all", "mine", "shared"] as const).map((scope) => (
        <button
          key={scope}
          type="button"
          className={scope === current ? "ph-chip on" : "ph-chip"}
          aria-pressed={scope === current}
          data-el={`ver-${scope}`}
          onClick={() => {
            if (scope !== current) haptic("tap");
            onChange(scope);
          }}
        >
          <span>
            {SCOPE_LABELS[scope]}
            {scope === "shared" && sharedCount > 0 ? <i className="ph-num">{sharedCount}</i> : null}
          </span>
        </button>
      ))}
    </div>
  );
}

type SearchScreenProps = { rows: PhoneRow[]; viewer: { name: string; email: string }; folders: Shelf[]; teams: TeamShelves; asksAboutWeek: boolean };

export function SearchScreen({ rows, viewer, folders, teams, asksAboutWeek }: SearchScreenProps) {
  useFreshOnReturn();
  const params = useSearchParams();
  const scope = searchScopeFrom(params.get(SCOPE_PARAM));
  const [text, setText] = useState(() => params.get(QUERY_PARAM) ?? "");
  const [warm, setWarm] = useState(false);
  const { state } = useBrowserKeys();
  const search = useMeetingSearch(viewer.email, text, rows, warm);
  const askView = useAskView();
  const asking = useAskTurns("/api/ask");
  const recipes = useRecipes();
  const { recipes: known, load } = recipes;
  const { query } = search;
  const scoped = useMemo(() => rows.filter((row) => inScope(row, scope)), [rows, scope]);
  const sharedCount = useMemo(() => rows.filter((row) => !row.isMine).length, [rows]);
  const hasSealed = rows.some((row) => row.sealed);
  const asks = rows.some((row) => !row.sealed);
  const questions = asks ? [...(asksAboutWeek ? WEEK_QUESTIONS : []), ...(known?.mine ?? [])] : null;

  useEffect(() => {
    if (asks && !known) void load();
  }, [asks, known, load]);

  useEffect(() => {
    const timer = setTimeout(() => writeParam(QUERY_PARAM, query), URL_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [query, askView.open]);

  function ask(question: string) {
    haptic("tap");
    askView.show();
    if (!asking.busy) void asking.ask(question);
  }

  const label = asks ? "Buscar ou perguntar" : "Buscar";
  return (
    <main className="ph-page ph-push finding" data-el="busca">
      <SearchField text={text} label={label} onText={setText} onFocus={() => setWarm(true)} />
      <OfflineLine />
      {query ? (
        <SearchFound search={search} viewer={viewer} readsSealed={hasSealed && state.kind === "linked"} onAsk={asks ? () => ask(query) : null} />
      ) : (
        <>
          <ScopeChips current={scope} sharedCount={sharedCount} onChange={(next) => writeParam(SCOPE_PARAM, next === "all" ? "" : next)} />
          {scope === "all" ? (
            <SearchShelves folders={folders} teams={teams} questions={questions} onAsk={ask} onOpenAsk={askView.show} />
          ) : (
            <PhoneMeetings
              key={scope}
              rows={scoped}
              viewer={viewer}
              place="list"
              empty={
                <div className="ph-empty near" data-el="lista-vazia">
                  <h2>{SCOPE_EMPTY[scope].title}</h2>
                  <p>{SCOPE_EMPTY[scope].text}</p>
                </div>
              }
            />
          )}
        </>
      )}
      {query || scope !== "all" ? <KeyLine needsKey={(query ? rows : scoped).some(opensOnlyWithKey)} /> : null}
      {asks && askView.open ? (
        <AskScreen title="Suas reuniões" reading="Lendo as reuniões" leavesOut={hasSealed ? "As reuniões cifradas ficam de fora." : null} asking={asking} recipes={recipes} onClose={askView.hide} />
      ) : null}
    </main>
  );
}
