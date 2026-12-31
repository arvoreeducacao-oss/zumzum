"use client";

import { useState } from "react";
import { CalendarIcon } from "./icons";

export const AGENDA_INVITE_COOKIE = "aveia_agenda_convite";

export function AgendaInvite() {
  const [hidden, setHidden] = useState(false);
  if (hidden) return null;
  const dismiss = () => {
    document.cookie = `${AGENDA_INVITE_COOKIE}=nao; Path=/; Max-Age=31536000; SameSite=Lax`;
    setHidden(true);
  };
  return (
    <div className="cardx agenda-invite" data-el="agenda-convite">
      <span className="ic">
        <CalendarIcon />
      </span>
      <div>
        <b>Veja as reuniões de hoje aqui</b>
        <div className="muted small">Conecte sua agenda do Google e entre em cada reunião com um clique. O ZumZum só lê os eventos, não muda nada.</div>
      </div>
      <div className="row">
        <a href="/api/calendar/connect" className="btn primary sm" data-el="agenda-conectar">
          Conectar agenda
        </a>
        <button type="button" className="btn ghost sm" onClick={dismiss} data-el="agenda-agora-nao">
          Agora não
        </button>
      </div>
    </div>
  );
}
