"use client";

import Link from "next/link";
import { useState } from "react";
import { api } from "@/lib/client-api";
import { CloseIcon } from "./icons";

export function AiKeyNotice() {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;

  const dismiss = () => {
    setHidden(true);
    void api("/api/ai-key/notice", { method: "DELETE" }).catch(() => undefined);
  };

  return (
    <div className="notice ai-key-notice" role="status" data-el="aviso-chave-falhou">
      <span className="notice-text">
        <b>Sua chave de IA parou de funcionar</b>
        <span>As notas continuam saindo normalmente. Arrume a chave para elas voltarem a sair pela sua conta.</span>
      </span>
      <Link href="/configuracoes/chave-de-ia" className="btn sm" data-el="ver-a-chave">
        Ver a chave
      </Link>
      <button type="button" className="icon-btn" aria-label="Fechar o aviso" onClick={dismiss} data-el="fechar-aviso-chave">
        <CloseIcon />
      </button>
    </div>
  );
}
