"use client";

import { type ReactNode, Suspense, use, useEffect, useRef } from "react";
import { clockTime } from "@/lib/format";
import { haptic } from "@/lib/haptics";
import { FIRST_ATTEMPTS, useBrowserLink } from "../use-browser-link";
import { PhoneBack } from "./note/NoteTopBar";
import { OfflineLine } from "./OfflineLine";
import { PhoneIcon } from "./PhoneIcon";
import { useGoBack } from "./use-back";

const HOME = "/";

function Pair() {
  return (
    <div className="ph-pair" aria-hidden="true">
      <PhoneIcon name="laptop" size={44} />
      <span className="ph-glyph" />
      <PhoneIcon name="device-mobile" size={38} />
    </div>
  );
}

function Frame({ dataEl, title, children, foot }: { dataEl: string; title: string; children: ReactNode; foot: ReactNode }) {
  return (
    <main className="ph-page reading ph-push ph-linking" data-el={dataEl}>
      <header className="ph-nav">
        <PhoneBack href={HOME} label="Voltar" />
      </header>
      <div className="ph-head">
        <h1>{title}</h1>
      </div>
      <OfflineLine />
      {children}
      <div className="ph-foot">{foot}</div>
    </main>
  );
}

function StateLine({ tone, text, expiresAt }: { tone: "info" | "bad"; text: string; expiresAt: string | null }) {
  return (
    <p className="ph-link-state">
      <span role={tone === "bad" ? "alert" : "status"} data-el={tone === "bad" ? "codigo-errado" : undefined}>
        <i className={`ph-dot ${tone}`} aria-hidden="true" />
        {text}
      </span>
      {expiresAt ? <span className="ph-num">Vence às {clockTime(expiresAt)}</span> : null}
    </p>
  );
}

function OpensHere({ sealedMeetings }: { sealedMeetings: Promise<number | null> }) {
  const count = use(sealedMeetings);
  if (!count) return "As suas reuniões abrem aqui agora.";
  return count === 1 ? "1 reunião cifrada abre aqui agora." : `${count} reuniões cifradas abrem aqui agora.`;
}

export function PhoneLinkBrowser({ email, sealedMeetings }: { email: string; sealedMeetings: Promise<number | null> }) {
  const { stage, label, expiresAt, cancel, again } = useBrowserLink(email);
  const leave = useGoBack(HOME);
  const attemptsLeft = stage.kind === "code" ? stage.attemptsLeft : FIRST_ATTEMPTS;
  const seenAttempts = useRef(FIRST_ATTEMPTS);

  useEffect(() => {
    if (stage.kind === "linked") haptic("done");
    if (stage.kind === "ended") haptic("wrong");
  }, [stage.kind]);

  useEffect(() => {
    if (attemptsLeft < seenAttempts.current) haptic("wrong");
    seenAttempts.current = attemptsLeft;
  }, [attemptsLeft]);

  if (stage.kind === "linked") {
    return (
      <main className="ph-page reading ph-linking ready" data-el="navegador-ligado">
        <Pair />
        <div className="ph-head">
          <h1>Este celular está ligado</h1>
          <p role="status">
            <Suspense fallback="As suas reuniões abrem aqui agora.">
              <OpensHere sealedMeetings={sealedMeetings} />
            </Suspense>{" "}
            A chave fica só neste celular.
          </p>
        </div>
        <div className="ph-foot">
          <button type="button" className="ph-bt w" data-el="ver-minhas-reunioes" onClick={leave}>
            Ver as reuniões
          </button>
        </div>
      </main>
    );
  }

  if (stage.kind === "ended") {
    return (
      <Frame
        dataEl="pedido-encerrado"
        title={stage.title}
        foot={
          <button type="button" className="ph-bt w" data-el="pedir-de-novo" onClick={again}>
            Pedir de novo
          </button>
        }
      >
        <p className="ph-link-why" role="alert">
          {stage.detail}
        </p>
      </Frame>
    );
  }

  const cancelButton = (
    <button
      type="button"
      className="ph-bt ph-glass"
      data-el="cancelar-pedido"
      onClick={() => {
        cancel();
        leave();
      }}
    >
      Cancelar
    </button>
  );

  if (stage.kind === "code") {
    const missed = stage.attemptsLeft < FIRST_ATTEMPTS;
    return (
      <Frame dataEl="codigo-para-o-app" title={missed ? "Digite o código de novo" : "Digite este código no computador"} foot={cancelButton}>
        <p className="ph-code ph-num" aria-label={`Código ${stage.code.replace(/\s/g, "").split("").join(" ")}`} data-el="codigo">
          {stage.code.split(" ").map((half, index) => (
            <span key={index}>{half}</span>
          ))}
        </p>
        <StateLine
          tone={missed ? "bad" : "info"}
          text={missed ? `Não conferiu. ${stage.attemptsLeft === 1 ? "Resta 1 tentativa." : `Restam ${stage.attemptsLeft} tentativas.`}` : "Esperando o código"}
          expiresAt={expiresAt}
        />
      </Frame>
    );
  }

  return (
    <Frame dataEl="esperando-o-app" title="Abra o ZumZum no computador" foot={cancelButton}>
      <Pair />
      <ol className="ph-link-steps">
        <li>Use o computador em que você já lê as suas reuniões.</li>
        <li>Ele mostra o pedido &quot;{label}&quot;.</li>
        <li>Digite lá o código que vai aparecer aqui.</li>
      </ol>
      <StateLine tone="info" text={stage.kind === "starting" ? "Criando o pedido" : "Esperando o computador"} expiresAt={expiresAt} />
    </Frame>
  );
}
