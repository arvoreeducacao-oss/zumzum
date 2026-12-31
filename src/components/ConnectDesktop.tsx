"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { CopyIcon } from "./icons";
import { NoteNotice, ThinkingDots } from "./NoteNotice";

type Props = { serverUrl: string };

type Phase = "creating" | "opened" | "failed";

export function ConnectDesktop({ serverUrl }: Props) {
  const [phase, setPhase] = useState<Phase>("creating");
  const [token, setToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [copied, setCopied] = useState<"server" | "token" | null>(null);
  const started = useRef(false);

  useEffect(() => {
    if (started.current) return;
    started.current = true;
    void (async () => {
      try {
        const created = await api<{ token: string }>("/api/app-tokens", { body: { label: `App em ${navigator.platform || "computador"}` } });
        setToken(created.token);
        setPhase("opened");
        window.location.href = `aveia://connect?server=${encodeURIComponent(serverUrl)}&token=${encodeURIComponent(created.token)}`;
      } catch (caught) {
        setError(errorMessage(caught));
        setPhase("failed");
      }
    })();
  }, [serverUrl]);

  async function copy(kind: "server" | "token", text: string) {
    try {
      await navigator.clipboard.writeText(text);
      setCopied(kind);
      setTimeout(() => setCopied(null), 2000);
    } catch {}
  }

  return (
    <section className="settings-card" data-el="conectar-app">
      {phase === "creating" ? <NoteNotice tone="info" icon={<ThinkingDots />} role="status" title="Gerando a chave do app" /> : null}
      {phase === "opened" ? (
        <NoteNotice
          tone="ok"
          role="status"
          dataEl="app-aberto"
          title="Abrindo o app"
          detail="Se o ZumZum abriu no computador e mostrou sua conta, pode fechar esta página. Se nada abriu, cole os dois campos abaixo no app."
        />
      ) : null}
      {error ? <NoteNotice tone="error" role="alert" title={error} /> : null}
      {token ? (
        <>
          <p className="settings-card-hint settings-gap">Endereço do ZumZum</p>
          <div className="settings-copy">
            <code className="token-box" data-el="endereco">
              {serverUrl}
            </code>
            <button type="button" className="btn" data-el="copiar-endereco" onClick={() => void copy("server", serverUrl)}>
              <CopyIcon />
              <span aria-live="polite">{copied === "server" ? "Copiado" : "Copiar"}</span>
            </button>
          </div>
          <p className="settings-card-hint settings-gap">Token do app. Aparece só agora; se perder, volte aqui e gere outro.</p>
          <div className="settings-copy">
            <code className="token-box" data-el="token">
              {token}
            </code>
            <button type="button" className="btn" data-el="copiar-token" onClick={() => void copy("token", token)}>
              <CopyIcon />
              <span aria-live="polite">{copied === "token" ? "Copiado" : "Copiar"}</span>
            </button>
          </div>
        </>
      ) : null}
    </section>
  );
}
