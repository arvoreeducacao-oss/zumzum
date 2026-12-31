"use client";

import { useState } from "react";
import { errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import { PhoneSheet } from "./PhoneSheet";

type ConfirmSheetProps = { title: string; text: string; confirm: string; busy: string; dataEl: string; onConfirm: () => Promise<void>; onClose: () => void };

export function ConfirmSheet({ title, text, confirm, busy, dataEl, onConfirm, onClose }: ConfirmSheetProps) {
  const [running, setRunning] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function run() {
    setRunning(true);
    setError(null);
    try {
      await onConfirm();
      haptic("done");
    } catch (caught) {
      haptic("wrong");
      setError(errorMessage(caught));
      setRunning(false);
    }
  }

  return (
    <PhoneSheet title={title} dataEl={dataEl} onClose={onClose}>
      <p className="ph-ask-first">{text}</p>
      {error ? (
        <p className="ph-note bad" role="alert">
          {error}
        </p>
      ) : null}
      <div className="ph-act">
        <button type="button" className="ph-bt press ph-grow" data-el="cancelar" disabled={running} onClick={onClose}>
          Cancelar
        </button>
        <button type="button" className="ph-bt no ph-grow" data-el="confirmar" disabled={running} onClick={() => void run()}>
          {running ? busy : confirm}
        </button>
      </div>
    </PhoneSheet>
  );
}
