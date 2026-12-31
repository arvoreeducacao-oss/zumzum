"use client";

import { useState } from "react";
import { Modal } from "./Modal";
import { followUpPlainText, useFollowUp } from "./use-follow-up";

const COPIED_MILLISECONDS = 2000;

export function FollowUpDraft({ meetingId }: { meetingId: string }) {
  const [open, setOpen] = useState(false);
  const { draft, busy, error, setError, write: writeDraft } = useFollowUp(meetingId);
  const [copied, setCopied] = useState(false);

  async function write() {
    setOpen(true);
    setCopied(false);
    await writeDraft();
  }

  async function copy() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(followUpPlainText(draft));
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_MILLISECONDS);
    } catch {
      setError("Não consegui copiar o rascunho. Selecione o texto e copie à mão.");
    }
  }

  return (
    <>
      <button type="button" className="btn sm" data-el="rascunho-email" onClick={() => void write()}>
        Rascunho de e-mail
      </button>
      {open ? (
        <Modal title="Rascunho de e-mail" description="Escrito a partir das notas. Revise antes de mandar: o ZumZum não envia nada." dataEl="dialogo-rascunho-email" onClose={() => setOpen(false)} width={620}>
          {busy ? (
            <p className="muted" role="status" style={{ marginTop: 14 }}>
              Escrevendo o rascunho
            </p>
          ) : null}
          {error ? (
            <p className="notice r" role="alert" style={{ marginTop: 14 }}>
              <span>{error}</span>
            </p>
          ) : null}
          {draft && !busy ? (
            <div style={{ marginTop: 14, display: "grid", gap: 10 }}>
              <label className="small">
                <b>Assunto</b>
                <input className="field" readOnly value={draft.subject} style={{ marginTop: 4 }} data-el="rascunho-assunto" />
              </label>
              <label className="small">
                <b>Corpo</b>
                <textarea className="field" readOnly rows={12} value={draft.body} style={{ marginTop: 4 }} data-el="rascunho-corpo" />
              </label>
            </div>
          ) : null}
          <div className="row" style={{ marginTop: 16, gap: 8 }}>
            <button type="button" className="btn primary" disabled={!draft || busy} onClick={() => void copy()} data-el="copiar-rascunho">
              <span aria-live="polite">{copied ? "Rascunho copiado" : "Copiar rascunho"}</span>
            </button>
            <button type="button" className="btn" disabled={busy} onClick={() => void write()}>
              Escrever de novo
            </button>
            <span className="sp" />
            <button type="button" className="btn ghost" onClick={() => setOpen(false)}>
              Fechar
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
