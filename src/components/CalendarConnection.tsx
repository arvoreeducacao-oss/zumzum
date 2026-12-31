"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { CalendarIcon } from "./icons";
import { NoteNotice } from "./NoteNotice";

export function CalendarConnection({ googleEmail, hasPhoto }: { googleEmail: string | null; hasPhoto: boolean }) {
  const router = useRouter();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const disconnect = async () => {
    setBusy(true);
    setError("");
    try {
      await api("/api/calendar", { method: "DELETE" });
      router.refresh();
    } catch (failure) {
      setError(errorMessage(failure));
    } finally {
      setBusy(false);
    }
  };

  if (!googleEmail) {
    return (
      <section className="settings-card" data-el="agenda-desconectada">
        <div className="settings-status">
          <span className="settings-status-icon">
            <CalendarIcon />
          </span>
          <span className="settings-status-text">
            <b>Nenhuma agenda conectada</b>
            <span>O Google vai pedir sua permissão para o ZumZum ver os eventos da sua agenda e a sua foto de perfil. Use a mesma conta com que você entra aqui.</span>
          </span>
        </div>
        <div className="settings-line">
          <a href="/api/calendar/connect" className="btn primary" data-el="agenda-conectar">
            Conectar agenda do Google
          </a>
        </div>
      </section>
    );
  }
  return (
    <section className="settings-card" data-el="agenda-conectada">
      <div className="settings-status">
        <span className="settings-status-icon on">
          <CalendarIcon />
        </span>
        <span className="settings-status-text">
          <b>Conectada como {googleEmail}</b>
          <span>As reuniões de hoje aparecem na tela de início, com o botão de entrar.</span>
          {hasPhoto ? null : (
            <span data-el="agenda-sem-foto">
              Para sua foto do Google aparecer no ZumZum, <a href="/api/calendar/connect">conecte a agenda de novo</a>.
            </span>
          )}
        </span>
        <button type="button" className="btn" onClick={disconnect} disabled={busy} data-el="agenda-desconectar">
          {busy ? "Desconectando" : "Desconectar"}
        </button>
      </div>
      {error ? <NoteNotice tone="error" role="alert" title={error} /> : null}
    </section>
  );
}
