"use client";

import { countLabel } from "@/lib/format";
import { MeetingGroups } from "../MeetingGroups";
import { PhoneIcon } from "../PhoneIcon";
import { RowsSkeleton } from "../PhoneSkeleton";
import type { MeetingSearch } from "./use-meeting-search";

type SearchFoundProps = { search: MeetingSearch; viewer: { name: string; email: string }; readsSealed: boolean; onAsk: (() => void) | null };

function NothingFound({ search, readsSealed, onAsk }: Omit<SearchFoundProps, "viewer">) {
  if (search.failed) {
    return (
      <div className="ph-empty near" data-el="busca-falhou">
        <h2>Não consegui buscar agora</h2>
        <p>Confira a internet e tente de novo.</p>
        <button type="button" className="ph-bt w" data-el="buscar-de-novo" onClick={search.retry}>
          Tentar de novo
        </button>
      </div>
    );
  }
  return (
    <div className="ph-empty near" data-el="busca-vazia">
      <h2>Nada com “{search.query}”</h2>
      <p>{onAsk ? "Pergunte com outras palavras às suas reuniões." : "Tente com outras palavras."}</p>
      {onAsk ? (
        <button type="button" className="ph-bt w" aria-haspopup="dialog" data-el="perguntar-a-todas" onClick={onAsk}>
          <PhoneIcon name="chat-circle-text" size={20} />
          Perguntar
        </button>
      ) : null}
      {readsSealed ? <p className="aside">Nas reuniões cifradas, a busca lê o título, o resumo e as tarefas.</p> : null}
    </div>
  );
}

export function SearchFound({ search, viewer, readsSealed, onAsk }: SearchFoundProps) {
  const { found, pending, failed, query } = search;
  const total = found?.total ?? 0;
  const settled = found !== null && !pending;
  if (settled && total === 0) return <NothingFound search={search} readsSealed={readsSealed} onAsk={onAsk} />;
  return (
    <>
      <p className="sr-only" role="status">
        {settled ? countLabel(total, "resultado", "resultados") : "Buscando"}
      </p>
      {onAsk ? (
        <div className="ph-group-box lone">
          <button type="button" className="ph-op" aria-haspopup="dialog" data-el="perguntar-a-todas" onClick={onAsk}>
            <PhoneIcon name="chat-circle-text" />
            <span className="ph-grow ph-cut">Perguntar “{query}”</span>
            <em>
              <PhoneIcon name="caret-right" size={14} />
            </em>
          </button>
        </div>
      ) : null}
      {found && total > 0 ? <MeetingGroups groups={found.groups} hits={found.hits} viewer={viewer} /> : <RowsSkeleton />}
      {settled && failed ? (
        <p className="ph-line" role="status" data-el="busca-incompleta">
          Não consegui buscar em todas.
          <button type="button" className="ph-again" onClick={search.retry}>
            Tentar de novo
          </button>
        </p>
      ) : null}
    </>
  );
}
