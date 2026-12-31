"use client";

import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { BROWSER_KEY_BYTES, matchCode } from "@/lib/connector-crypto";
import { CheckIcon, CloseIcon, LaptopIcon, LockIcon, Logo } from "./icons";

type Props = {
  authorization: Record<string, string>;
  clientName: string;
  host: string;
  redirectUri: string;
  state: string | null;
};

type Phase =
  | { kind: "starting" }
  | { kind: "waiting"; code: string; requestId: string }
  | { kind: "finishing" }
  | { kind: "denied" }
  | { kind: "expired" }
  | { kind: "failed"; message: string };

const POLL_MILLISECONDS = 2000;

function base64Url(bytes: Uint8Array): string {
  let text = "";
  for (const byte of bytes) text += String.fromCharCode(byte);
  return btoa(text).replaceAll("+", "-").replaceAll("/", "_").replace(/=+$/, "");
}

export function connectorRedirect(redirectUri: string, values: Record<string, string | null>): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(values)) {
    if (value !== null) url.searchParams.set(name, value);
  }
  return url.toString();
}

export function ConnectorConsent({ authorization, clientName, host, redirectUri, state }: Props) {
  const [phase, setPhase] = useState<Phase>({ kind: "starting" });
  const request = useRef<Promise<{ code: string; requestId: string }> | null>(null);

  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | null = null;

    async function finish(requestId: string) {
      setPhase({ kind: "finishing" });
      const issued = await api<{ code: string; redirectUri: string }>(`/api/oauth/connector-requests/${requestId}/code`, { method: "POST", body: {} });
      window.location.assign(connectorRedirect(issued.redirectUri, { code: issued.code, state }));
    }

    async function poll(requestId: string) {
      if (stopped) return;
      try {
        const { status } = await api<{ status: string }>(`/api/oauth/connector-requests/${requestId}`);
        if (stopped) return;
        if (status === "approved") return await finish(requestId);
        if (status === "denied") return setPhase({ kind: "denied" });
        if (status === "expired" || status === "used") return setPhase({ kind: "expired" });
      } catch (caught) {
        if (stopped) return;
        setPhase({ kind: "failed", message: errorMessage(caught) });
        return;
      }
      timer = setTimeout(() => void poll(requestId), POLL_MILLISECONDS);
    }

    async function create() {
      const browserKey = globalThis.crypto.getRandomValues(new Uint8Array(BROWSER_KEY_BYTES));
      const code = await matchCode(browserKey);
      const created = await api<{ id: string }>("/api/oauth/connector-requests", {
        body: { authorization, browserKey: base64Url(browserKey) },
      });
      return { code, requestId: created.id };
    }

    request.current ??= create();
    request.current.then(
      ({ code, requestId }) => {
        if (stopped) return;
        setPhase({ kind: "waiting", code, requestId });
        timer = setTimeout(() => void poll(requestId), POLL_MILLISECONDS);
      },
      (caught: unknown) => {
        if (!stopped) setPhase({ kind: "failed", message: errorMessage(caught) });
      },
    );
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
    };
  }, [authorization, state]);

  const cancelHref = connectorRedirect(redirectUri, { error: "access_denied", state });

  return (
    <main className="consent">
      <div className="consent-card" data-el="cartao">
        <span className="consent-brand" data-el="marca">
          <Logo size={34} />
          <span>ZumZum</span>
        </span>
        <h1 data-el="titulo">O {clientName} quer ler o seu ZumZum</h1>
        <p className="consent-lede" data-el="texto">
          Suas reuniões são cifradas. Para o {clientName} ler, aprove a conexão no app do ZumZum no computador.
        </p>
        {phase.kind === "starting" ? (
          <p className="consent-lede" data-el="preparando" role="status">
            Preparando o pedido.
          </p>
        ) : null}
        {phase.kind === "waiting" ? (
          <div className="consent-scope" data-el="aguardando" role="status">
            <div>
              <span className="yes">
                <LaptopIcon />
              </span>
              <span>
                Abra o app do ZumZum. Ele mostra o pedido com o código <b data-el="codigo-conferencia">{phase.code}</b>. Confira se é o mesmo e toque em Aprovar.
              </span>
            </div>
          </div>
        ) : null}
        {phase.kind === "finishing" ? (
          <p className="consent-lede" data-el="concluindo" role="status">
            Aprovado. Voltando para {host}.
          </p>
        ) : null}
        {phase.kind === "denied" ? (
          <p className="consent-lede" data-el="recusado" role="alert">
            A conexão foi recusada no app.
          </p>
        ) : null}
        {phase.kind === "expired" ? (
          <p className="consent-lede" data-el="vencido" role="alert">
            O pedido venceu. Volte ao {clientName} e conecte de novo.
          </p>
        ) : null}
        {phase.kind === "failed" ? (
          <p className="consent-lede" data-el="falhou" role="alert">
            {phase.message}
          </p>
        ) : null}
        <div className="consent-scope" data-el="o-que-pode">
          <div>
            <span className="yes">
              <CheckIcon color="currentColor" />
            </span>
            <span>Lê as reuniões, notas e transcrições que você vê aqui. As cifradas, só enquanto o app do ZumZum estiver aberto no computador.</span>
          </div>
          <div>
            <span className="yes">
              <LockIcon />
            </span>
            <span>A cada pergunta, o app abre só o que ela pede, e o servidor repassa a resposta sem guardar. O Pólen não guarda nenhuma chave das suas reuniões.</span>
          </div>
          <div>
            <span className="no">
              <CloseIcon />
            </span>
            <span>Não grava, não muda e não apaga nada.</span>
          </div>
        </div>
        <div className="consent-actions">
          <a className="btn ghost lg" href={cancelHref} data-el="agora-nao">
            Agora não
          </a>
        </div>
        <p className="small consent-note" data-el="como-desligar">
          Para desligar, vá em Configurações, Assistente de IA, e toque em Revogar.
        </p>
      </div>
    </main>
  );
}
