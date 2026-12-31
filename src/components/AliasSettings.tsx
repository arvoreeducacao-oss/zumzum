"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import type { AliasOrigin, UserAlias } from "@/lib/user-aliases";

type Props = { initial: UserAlias[]; aliasChars: number; maxAliases: number };

const ORIGIN_HINT: Record<AliasOrigin, string> = {
  self: "",
  learned: "aprendido numa reunião",
  slack: "do Slack",
};

export function AliasSettings({ initial, aliasChars, maxAliases }: Props) {
  const [aliases, setAliases] = useState<UserAlias[]>(initial);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function save(next: string[]): Promise<boolean> {
    setBusy(true);
    setError(null);
    try {
      const result = await api<{ aliases: UserAlias[] }>("/api/aliases", { method: "PUT", body: { aliases: next } });
      setAliases(result.aliases);
      return true;
    } catch (caught) {
      setError(errorMessage(caught));
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function add(event: React.FormEvent) {
    event.preventDefault();
    if (await save([...aliases.map((entry) => entry.alias), draft])) setDraft("");
  }

  return (
    <section className="settings-card" aria-labelledby="apelidos-titulo" data-el="apelidos">
      <b className="settings-card-title" id="apelidos-titulo">
        Como te chamam nas reuniões
      </b>
      <p className="settings-card-hint">Quando alguém te chama assim numa reunião, o ZumZum sabe que a voz é sua.</p>
      {aliases.length === 0 ? (
        <p className="muted small" style={{ marginTop: 12 }}>
          Nenhum apelido ainda.
        </p>
      ) : (
        <ul className="glossary settings-aliases" data-el="lista-apelidos">
          {aliases.map((entry) => (
            <li key={entry.alias} data-el="apelido">
              <span>
                <b>{entry.alias}</b>
                {ORIGIN_HINT[entry.origin] ? <span className="muted"> · {ORIGIN_HINT[entry.origin]}</span> : null}
              </span>
              <button
                type="button"
                className="btn ghost xs"
                disabled={busy}
                onClick={() => void save(aliases.filter((other) => other.alias !== entry.alias).map((other) => other.alias))}
                aria-label={`Tirar o apelido ${entry.alias}`}
              >
                Tirar
              </button>
            </li>
          ))}
        </ul>
      )}
      {aliases.length < maxAliases ? (
        <form className="glossary-form" onSubmit={(event) => void add(event)} style={{ marginTop: 12, gridTemplateColumns: "minmax(0,1fr) auto" }}>
          <label className="sr-only" htmlFor="apelido-novo">
            Apelido
          </label>
          <input id="apelido-novo" className="field" placeholder="Apelido, por exemplo Jota" maxLength={aliasChars} value={draft} onChange={(event) => setDraft(event.target.value)} data-el="apelido-campo" />
          <button type="submit" className="btn" disabled={busy || !draft.trim()} data-el="apelido-adicionar">
            Adicionar
          </button>
        </form>
      ) : (
        <p className="muted small" style={{ marginTop: 12 }}>
          Cabem até {maxAliases} apelidos. Tire um para pôr outro.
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
