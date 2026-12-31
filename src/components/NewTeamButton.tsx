"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { teamTabHref } from "@/lib/team-tabs";
import { PlusIcon } from "./icons";
import { Modal } from "./Modal";

const READER_OPTIONS = [
  { isPublic: false, title: "Só quem está no time", hint: null, dataEl: "time-privado" },
  { isPublic: true, title: "Toda a empresa", hint: "Só quem está no time compartilha reuniões nele.", dataEl: "time-publico" },
];

function NewTeamDialog({ onClose }: { onClose: () => void }) {
  const router = useRouter();
  const [name, setName] = useState("");
  const [isPublic, setIsPublic] = useState(false);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function create() {
    if (!name.trim() || creating) return;
    setCreating(true);
    setError(null);
    try {
      const created = await api<{ id: string }>("/api/folders", { body: { name, isPublic } });
      router.push(teamTabHref(created.id, "people"));
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setCreating(false);
    }
  }

  return (
    <Modal title="Novo time" description="Depois de criar, você chama as pessoas na página do time." dataEl="dialogo-novo-time" onClose={onClose}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void create();
        }}
      >
        <label className="field-label" htmlFor="nome-do-time">
          Nome
        </label>
        <input
          id="nome-do-time"
          className="field"
          data-el="nome-do-time"
          maxLength={60}
          autoComplete="off"
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "erro-nome-do-time" : undefined}
          onChange={(event) => setName(event.target.value)}
        />
        {error ? (
          <p className="field-error" id="erro-nome-do-time" role="alert">
            {error}
          </p>
        ) : null}
        <p className="field-label" id="quem-le-o-time-novo">
          Quem lê as reuniões do time
        </p>
        <div role="radiogroup" aria-labelledby="quem-le-o-time-novo">
          {READER_OPTIONS.map((option) => {
            const selected = option.isPublic === isPublic;
            return (
              <label key={option.dataEl} className={selected ? "opt on" : "opt"} data-el={option.dataEl}>
                <input type="radio" name="quem-le-o-time-novo" className="sr-only" checked={selected} onChange={() => setIsPublic(option.isPublic)} />
                <span className="radio" />
                <span>
                  <span className="t">{option.title}</span>
                  {option.hint ? <span className="s">{option.hint}</span> : null}
                </span>
              </label>
            );
          })}
        </div>
        <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
          <button type="button" className="btn ghost" data-el="cancelar" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary" data-el="criar-time" disabled={creating || !name.trim()}>
            {creating ? "Criando" : "Criar time"}
          </button>
        </div>
      </form>
    </Modal>
  );
}

export function NewTeamButton() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="btn primary" data-el="novo-time" onClick={() => setOpen(true)}>
        <PlusIcon />
        Novo time
      </button>
      {open ? <NewTeamDialog onClose={() => setOpen(false)} /> : null}
    </>
  );
}
