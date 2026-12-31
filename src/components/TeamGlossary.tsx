"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import type { GlossaryTerm } from "@/lib/glossary";

type Props = { folderId: string; initial: GlossaryTerm[]; canEdit: boolean; termChars: number; noteChars: number };

export function TeamGlossary({ folderId, initial, canEdit, termChars, noteChars }: Props) {
  const [terms, setTerms] = useState<GlossaryTerm[]>(initial);
  const [term, setTerm] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function add(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ term: GlossaryTerm }>(`/api/folders/${folderId}/glossary`, { body: { term, note } });
      setTerms((current) => [...current, result.term].sort((left, right) => left.term.localeCompare(right.term, "pt-BR")));
      setTerm("");
      setNote("");
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  async function remove(termId: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/folders/${folderId}/glossary/${termId}`, { method: "DELETE" });
      setTerms((current) => current.filter((entry) => entry.id !== termId));
    } catch (caught) {
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="team-panel" aria-label="Glossário do time" data-el="glossario-time">
      <p className="team-hint" data-el="glossario-o-que-e">
        O ZumZum escreve as notas do time com esta grafia.
      </p>
      {terms.length === 0 ? (
        <p className="muted small" style={{ marginTop: 12 }}>
          Nenhum termo ainda.
        </p>
      ) : (
        <ul className="glossary" style={{ marginTop: 12 }}>
          {terms.map((entry) => (
            <li key={entry.id} data-el="glossario-termo">
              <span>
                <b>{entry.term}</b>
                {entry.note ? <span className="muted"> · {entry.note}</span> : null}
              </span>
              {canEdit ? (
                <button type="button" className="btn ghost xs" disabled={busy} onClick={() => void remove(entry.id)} aria-label={`Tirar ${entry.term} do glossário`}>
                  Tirar
                </button>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      {canEdit ? (
        <form className="glossary-form" onSubmit={(event) => void add(event)} style={{ marginTop: 12 }}>
          <label className="sr-only" htmlFor="glossario-novo-termo">
            Termo
          </label>
          <input id="glossario-novo-termo" className="field" placeholder="Termo, por exemplo BNCC" maxLength={termChars} value={term} onChange={(event) => setTerm(event.target.value)} data-el="glossario-campo-termo" />
          <label className="sr-only" htmlFor="glossario-nova-nota">
            O que significa
          </label>
          <input id="glossario-nova-nota" className="field" placeholder="O que significa (opcional)" maxLength={noteChars} value={note} onChange={(event) => setNote(event.target.value)} data-el="glossario-campo-nota" />
          <button type="submit" className="btn" disabled={busy || !term.trim()} data-el="glossario-adicionar">
            Adicionar
          </button>
        </form>
      ) : (
        <p className="team-note">
          Só quem está no time muda o glossário.
        </p>
      )}
      {error ? (
        <p className="notice r" role="alert" style={{ marginTop: 10 }}>
          <span>{error}</span>
        </p>
      ) : null}
    </section>
  );
}
