"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useState } from "react";
import { api } from "@/lib/client-api";
import type { GranolaHomeNotice } from "@/lib/granola/labels";
import { AGENDA_INVITE_COOKIE } from "../AgendaInvite";
import { LINK_BROWSER_HREF } from "../BrowserGate";
import { useBrowserKeys } from "../BrowserKeys";
import { PhoneIcon } from "./PhoneIcon";

function Card({ title, text, dataEl, children }: { title: string; text?: string; dataEl: string; children: ReactNode }) {
  return (
    <section className="ph-next" data-el={dataEl}>
      <h2 className="t">{title}</h2>
      {text ? <p className="m">{text}</p> : null}
      <div className="r">{children}</div>
    </section>
  );
}

function LinkPhoneCard() {
  return (
    <section className="ph-next link" data-el="aviso-ligar-navegador">
      <div className="ph-pair" aria-hidden="true">
        <PhoneIcon name="laptop" size={44} />
        <span className="ph-glyph" />
        <PhoneIcon name="device-mobile" size={38} />
      </div>
      <h2 className="t">Ligue este celular</h2>
      <p className="m">Suas reuniões são cifradas. O seu computador passa a chave para elas abrirem aqui.</p>
      <Link href={LINK_BROWSER_HREF} className="ph-bt w" data-el="ligar-este-navegador">
        Ligar
      </Link>
    </section>
  );
}

function KeyFailedCard({ onRetry }: { onRetry: () => void }) {
  return (
    <Card title="Não consegui abrir a chave deste celular" text="Confira a internet e tente de novo." dataEl="chave-nao-abriu">
      <button type="button" className="ph-go solo" onClick={onRetry} data-el="tentar-de-novo">
        Tentar de novo
      </button>
    </Card>
  );
}

function AgendaCard({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Card title="Sua agenda não está ligada" text="Com ela, a próxima reunião aparece aqui." dataEl="agenda-convite">
      <a href="/api/calendar/connect" className="ph-go solo" data-el="agenda-conectar">
        Ligar a agenda
      </a>
      <button type="button" className="ph-go quiet" onClick={onDismiss} data-el="agenda-agora-nao">
        Agora não
      </button>
    </Card>
  );
}

function AiKeyCard({ onDismiss }: { onDismiss: () => void }) {
  return (
    <Card title="Sua chave de IA parou de funcionar" text="As notas continuam saindo normalmente. Arrume a chave para elas voltarem a sair pela sua conta." dataEl="aviso-chave-falhou">
      <Link href="/configuracoes/chave-de-ia" className="ph-go solo" data-el="ver-a-chave">
        Ver a chave
      </Link>
      <button type="button" className="ph-go quiet" onClick={onDismiss} data-el="fechar-aviso-chave">
        Agora não
      </button>
    </Card>
  );
}

function GranolaCard({ notice, onDismiss }: { notice: GranolaHomeNotice; onDismiss: () => void }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const resume = async () => {
    setBusy(true);
    await api("/api/granola/continue", { method: "POST" }).catch(() => undefined);
    router.push("/configuracoes/granola");
  };
  return (
    <Card title={notice.kind === "invite" ? "Traga suas reuniões do Granola" : notice.title} dataEl={notice.kind === "invite" ? "aviso-granola" : "aviso-granola-parou"}>
      {notice.kind === "invite" ? (
        <Link href="/configuracoes/granola" className="ph-go solo" data-el="aviso-trazer">
          Trazer
        </Link>
      ) : notice.connected ? (
        <button type="button" className="ph-go solo" disabled={busy} onClick={() => void resume()} data-el="aviso-continuar">
          Continuar
        </button>
      ) : (
        <a href="/api/granola/connect" className="ph-go solo" data-el="aviso-entrar-no-granola">
          Entrar no Granola
        </a>
      )}
      <button type="button" className="ph-go quiet" onClick={onDismiss} data-el="aviso-dispensar">
        Agora não
      </button>
    </Card>
  );
}

type CardKind = "agenda" | "ai-key" | "granola";

export function HomeCards({ invitesAgenda, aiKeyFailed, granola }: { invitesAgenda: boolean; aiKeyFailed: boolean; granola: GranolaHomeNotice | null }) {
  const { state, reload } = useBrowserKeys();
  const [dismissed, setDismissed] = useState<ReadonlySet<CardKind>>(() => new Set());
  const dismiss = (kind: CardKind) => setDismissed((current) => new Set([...current, kind]));

  if (state.kind === "unlinked") return <LinkPhoneCard />;
  if (state.kind === "checking") return null;
  if (state.kind === "failed") return <KeyFailedCard onRetry={reload} />;
  if (aiKeyFailed && !dismissed.has("ai-key")) {
    return (
      <AiKeyCard
        onDismiss={() => {
          dismiss("ai-key");
          void api("/api/ai-key/notice", { method: "DELETE" }).catch(() => undefined);
        }}
      />
    );
  }
  if (invitesAgenda && !dismissed.has("agenda")) {
    return (
      <AgendaCard
        onDismiss={() => {
          dismiss("agenda");
          document.cookie = `${AGENDA_INVITE_COOKIE}=nao; Path=/; Max-Age=31536000; SameSite=Lax`;
        }}
      />
    );
  }
  if (granola && !dismissed.has("granola")) {
    return (
      <GranolaCard
        notice={granola}
        onDismiss={() => {
          dismiss("granola");
          void api("/api/preferences/granola-notice", { method: "POST" }).catch(() => undefined);
        }}
      />
    );
  }
  return null;
}
