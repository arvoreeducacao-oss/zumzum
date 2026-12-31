"use client";

import { useEffect, useRef } from "react";
import { haptic } from "@/lib/haptics";
import { followUpPlainText, useFollowUp } from "../../use-follow-up";
import { PhoneSheet } from "../PhoneSheet";
import { usePhoneToast } from "../PhoneToast";

export function FollowUpSheet({ meetingId, onClose }: { meetingId: string; onClose: () => void }) {
  const toast = usePhoneToast();
  const { draft, busy, error, setError, write } = useFollowUp(meetingId);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void write();
  });

  async function copy() {
    if (!draft) return;
    try {
      await navigator.clipboard.writeText(followUpPlainText(draft));
      haptic("tap");
      toast({ text: "Rascunho copiado" });
    } catch {
      setError("Não consegui copiar o rascunho. Selecione o texto e copie à mão.");
    }
  }

  return (
    <PhoneSheet title="E-mail de acompanhamento" note="Revise antes de mandar: o ZumZum não envia nada." dataEl="folha-email" onClose={onClose}>
      {busy || (!draft && !error) ? (
        <div className="ph-draft" role="status" aria-label="Escrevendo o rascunho">
          <span className="ph-sk" style={{ width: "70%", height: 16 }} />
          <span className="ph-sk" style={{ width: "94%", height: 13, marginTop: 16 }} />
          <span className="ph-sk" style={{ width: "88%", height: 13, marginTop: 10 }} />
          <span className="ph-sk" style={{ width: "52%", height: 13, marginTop: 10 }} />
        </div>
      ) : null}
      {draft && !busy ? (
        <div className="ph-draft" data-el="rascunho">
          <h3 data-el="rascunho-assunto">{draft.subject}</h3>
          <p data-el="rascunho-corpo">{draft.body}</p>
        </div>
      ) : null}
      {error ? (
        <p className="ph-note bad" role="alert">
          {error}
        </p>
      ) : null}
      <div className="ph-act">
        <button type="button" className="ph-bt press" disabled={busy} data-el="escrever-de-novo" onClick={() => void write()}>
          Escrever de novo
        </button>
        <button type="button" className="ph-bt w ph-grow" disabled={!draft || busy} data-el="copiar-rascunho" onClick={() => void copy()}>
          Copiar
        </button>
      </div>
    </PhoneSheet>
  );
}
