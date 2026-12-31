"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { api } from "@/lib/client-api";
import type { GranolaHomeNotice } from "@/lib/granola/labels";
import { DownloadIcon } from "./icons";

const CONNECTION_PATH = "/configuracoes/granola";
const CONNECT_URL = "/api/granola/connect";

export function GranolaNotice({ notice }: { notice: GranolaHomeNotice }) {
  const router = useRouter();
  const [hidden, setHidden] = useState(false);
  const [busy, setBusy] = useState(false);
  if (hidden) return null;

  const dismiss = () => {
    setHidden(true);
    void api("/api/preferences/granola-notice", { method: "POST" }).catch(() => undefined);
  };

  const resume = async () => {
    setBusy(true);
    await api("/api/granola/continue", { method: "POST" }).catch(() => undefined);
    router.push(CONNECTION_PATH);
  };

  return (
    <div className="granola-invite" data-el={notice.kind === "invite" ? "aviso-granola" : "aviso-granola-parou"}>
      <span className="conn-ic on">
        <DownloadIcon size={18} />
      </span>
      <b>{notice.kind === "invite" ? "Traga suas reuniões do Granola" : notice.title}</b>
      <span className="row">
        {notice.kind === "invite" ? (
          <Link href={CONNECTION_PATH} className="btn primary" data-el="aviso-trazer">
            Trazer
          </Link>
        ) : notice.connected ? (
          <button type="button" className="btn primary" disabled={busy} onClick={() => void resume()} data-el="aviso-continuar">
            Continuar
          </button>
        ) : (
          <a href={CONNECT_URL} className="btn primary" data-el="aviso-entrar-no-granola">
            Entrar no Granola
          </a>
        )}
        <button type="button" className="btn ghost" onClick={dismiss} data-el="aviso-dispensar">
          Dispensar
        </button>
      </span>
    </div>
  );
}
