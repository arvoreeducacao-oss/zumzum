"use client";

import Link from "next/link";
import type { ReactNode } from "react";
import { useBrowserKeys } from "./BrowserKeys";
import { LockIcon } from "./icons";
import { NewRecordingButton } from "./RecorderProvider";

export const LINK_BROWSER_HREF = "/link-browser";

export function LinkBrowserNotice() {
  const { place } = useBrowserKeys();
  return (
    <div className="notice own-icon link-browser-notice" role="status" data-el="aviso-ligar-navegador">
      <span className="notice-icon" aria-hidden="true">
        <LockIcon />
      </span>
      <span className="notice-text">
        <b>Suas reuniões estão cifradas</b>
        <span>Ligue este {place} ao app do computador para ver as suas reuniões aqui.</span>
      </span>
      <Link href={LINK_BROWSER_HREF} className="btn primary sm" data-el="ligar-este-navegador">
        Ligar este {place}
      </Link>
    </div>
  );
}

function RecordOnly({ heading }: { heading: string }) {
  return (
    <div className="col" data-el="inicio-so-gravar">
      <LinkBrowserNotice />
      <h1 style={{ marginTop: 24 }}>{heading}</h1>
      <section className="cardx record-card" aria-labelledby="gravar-uma-reuniao" data-el="gravar-uma-reuniao">
        <h2 id="gravar-uma-reuniao">Gravar uma reunião</h2>
        <p className="muted">A gravação sai cifrada para a sua chave. O resumo fica pronto quando o app do computador abrir.</p>
        <NewRecordingButton label="Começar a gravar" dataEl="comecar-a-gravar" />
      </section>
    </div>
  );
}

function KeysFailed() {
  const { place, reload } = useBrowserKeys();
  return (
    <div className="col" data-el="chave-nao-abriu">
      <div className="notice r" role="alert">
        <span className="notice-text">
          <b>Não consegui abrir a chave deste {place}</b>
          <span>Confira a internet e tente de novo.</span>
        </span>
        <button type="button" className="btn sm" onClick={reload} data-el="tentar-de-novo">
          Tentar de novo
        </button>
      </div>
    </div>
  );
}

export function BrowserGate({ heading, children }: { heading: string; children: ReactNode }) {
  const { state } = useBrowserKeys();
  if (state.kind === "off" || state.kind === "linked") return <>{children}</>;
  if (state.kind === "unlinked") return <RecordOnly heading={heading} />;
  if (state.kind === "failed") return <KeysFailed />;
  return <div className="col" aria-busy="true" data-el="abrindo-a-chave" />;
}

export function ListGate({ children }: { children: ReactNode }) {
  const { state } = useBrowserKeys();
  if (state.kind === "off" || state.kind === "linked") return <>{children}</>;
  if (state.kind === "unlinked") {
    return (
      <div className="list-gate">
        <LinkBrowserNotice />
      </div>
    );
  }
  if (state.kind === "failed") return <KeysFailed />;
  return <div aria-busy="true" data-el="abrindo-a-chave" />;
}

export function LinkedOnly({ children }: { children: ReactNode }) {
  const { state } = useBrowserKeys();
  return state.kind === "off" || state.kind === "linked" ? <>{children}</> : null;
}
