"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback } from "react";
import { clockTime } from "@/lib/format";
import { CheckIcon } from "./icons";
import { FIRST_ATTEMPTS, useBrowserLink } from "./use-browser-link";

export function LinkBrowser({ email }: { email: string }) {
  const router = useRouter();
  const { place, stage, label, expiresAt, cancel: cancelRequest, again } = useBrowserLink(email);

  const cancel = useCallback(() => {
    cancelRequest();
    router.push("/");
  }, [cancelRequest, router]);

  if (stage.kind === "linked") {
    return (
      <div className="col link-browser" data-el="navegador-ligado">
        <span className="link-browser-ok" aria-hidden="true">
          <CheckIcon color="currentColor" />
        </span>
        <h1>Este {place} está ligado</h1>
        <p className="muted">As suas reuniões abrem aqui. A chave fica só neste {place} e sai quando você {place === "celular" ? "sai do app" : "clica em Sair"}.</p>
        <div className="link-browser-actions">
          <Link href="/" className="btn primary" data-el="ver-minhas-reunioes">
            Ver as minhas reuniões
          </Link>
        </div>
      </div>
    );
  }

  if (stage.kind === "ended") {
    return (
      <div className="col link-browser" data-el="pedido-encerrado">
        <h1>{stage.title}</h1>
        <p className="link-browser-error" role="alert">
          {stage.detail}
        </p>
        <div className="link-browser-actions">
          <button type="button" className="btn primary" onClick={again} data-el="pedir-de-novo">
            Pedir de novo
          </button>
          <Link href="/" className="btn" data-el="voltar-ao-inicio">
            Voltar ao início
          </Link>
        </div>
      </div>
    );
  }

  const expires = expiresAt ? <p className="muted small">O pedido vence às {clockTime(expiresAt)}.</p> : null;

  if (stage.kind === "code") {
    const missed = stage.attemptsLeft < FIRST_ATTEMPTS;
    return (
      <div className="col link-browser" data-el="codigo-para-o-app">
        <h1>Digite este código no app</h1>
        <p className="muted">O app do computador está pedindo o código. Ele confirma que o pedido saiu deste {place}.</p>
        <div className="cardx link-browser-card">
          <p className="link-code" aria-label={`Código ${stage.code.split("").join(" ")}`} data-el="codigo">
            {stage.code}
          </p>
          {missed ? (
            <p className="link-browser-error" role="alert" data-el="codigo-errado">
              O código não conferiu no app. Confira os números e digite de novo. {stage.attemptsLeft === 1 ? "Resta 1 tentativa." : `Restam ${stage.attemptsLeft} tentativas.`}
            </p>
          ) : (
            <p className="status-dot wait" role="status">
              Esperando a aprovação no app
            </p>
          )}
          {expires}
        </div>
        <div className="link-browser-actions">
          <button type="button" className="btn" onClick={cancel} data-el="cancelar-pedido">
            Cancelar
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="col link-browser" data-el="esperando-o-app">
      <h1>Ligar este {place}</h1>
      <p className="muted">Abra o ZumZum no seu computador. Ele mostra o pedido em alguns segundos.</p>
      <div className="cardx link-browser-card" aria-busy={stage.kind === "starting"}>
        <p className="status-dot wait" role="status">
          {stage.kind === "starting" ? "Criando o pedido" : "Esperando o app do computador"}
        </p>
        <ol className="link-steps">
          <li>
            <span className="link-step-n" aria-hidden="true">
              1
            </span>
            <span>Abra o ZumZum no computador em que você já lê as suas reuniões.</span>
          </li>
          <li>
            <span className="link-step-n" aria-hidden="true">
              2
            </span>
            <span>Ele mostra o pedido &quot;{label}&quot;.</span>
          </li>
          <li>
            <span className="link-step-n" aria-hidden="true">
              3
            </span>
            <span>Digite lá o código que aparece aqui.</span>
          </li>
        </ol>
        {expires}
      </div>
      <div className="link-browser-actions">
        <button type="button" className="btn" onClick={cancel} data-el="cancelar-pedido">
          Cancelar
        </button>
      </div>
    </div>
  );
}
