"use client";

import { useEffect, useState } from "react";

export function CopyConsentButton({ message, className = "btn sm", dataEl = "copiar-aviso" }: { message: string; className?: string; dataEl?: string }) {
  const [state, setState] = useState<"idle" | "copied" | "failed">("idle");

  useEffect(() => {
    if (state === "idle") return;
    const timer = setTimeout(() => setState("idle"), 2000);
    return () => clearTimeout(timer);
  }, [state]);

  async function copy() {
    try {
      await navigator.clipboard.writeText(message);
      setState("copied");
    } catch {
      setState("failed");
    }
  }

  return (
    <button type="button" className={className} data-el={dataEl} onClick={() => void copy()} title={message}>
      <span aria-live="polite">{state === "copied" ? "Aviso copiado" : state === "failed" ? "Não consegui copiar" : "Copiar aviso"}</span>
    </button>
  );
}
