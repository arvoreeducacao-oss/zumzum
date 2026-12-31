"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/client-api";
import { Modal } from "./Modal";

type FolderNameDialogProps = {
  title: string;
  description: string;
  submitLabel: string;
  initialName?: string;
  dataEl: string;
  onSubmit: (name: string) => Promise<void>;
  onClose: () => void;
};

export function FolderNameDialog({ title, description, submitLabel, initialName = "", dataEl, onSubmit, onClose }: FolderNameDialogProps) {
  const [name, setName] = useState(initialName);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit() {
    if (!name.trim() || busy) return;
    setBusy(true);
    setError(null);
    try {
      await onSubmit(name);
    } catch (caught) {
      setError(errorMessage(caught));
      setBusy(false);
    }
  }

  return (
    <Modal title={title} description={description} dataEl={dataEl} onClose={onClose} width={440}>
      <form
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <label className="field-label" htmlFor="nome-da-pasta">
          Nome
        </label>
        <input
          id="nome-da-pasta"
          className="field"
          data-el="nome-da-pasta"
          maxLength={60}
          autoComplete="off"
          value={name}
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "erro-nome-da-pasta" : undefined}
          onChange={(event) => setName(event.target.value)}
        />
        {error ? (
          <p className="field-error" id="erro-nome-da-pasta" role="alert">
            {error}
          </p>
        ) : null}
        <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
          <button type="button" className="btn ghost" data-el="cancelar" onClick={onClose}>
            Cancelar
          </button>
          <button type="submit" className="btn primary" data-el="salvar-pasta" disabled={busy || !name.trim()}>
            {submitLabel}
          </button>
        </div>
      </form>
    </Modal>
  );
}
