"use client";

import Link from "next/link";
import { useCallback, useEffect, useState } from "react";
import { BROWSER_HEADER } from "@/lib/browser-header";
import { unlinkBrowser } from "@/lib/browser-session";
import { wipeVault } from "@/lib/browser-vault";
import { api, errorMessage } from "@/lib/client-api";
import { dayMonthLabel, dayMonthTimeLabel } from "@/lib/format";
import { useBrowserKeys } from "./BrowserKeys";
import { LINK_BROWSER_HREF } from "./BrowserGate";
import { Modal } from "./Modal";

type LinkedBrowser = { id: string; label: string; createdAt: string; lastUsedAt: string | null; current: boolean };

type Listing = { kind: "loading" } | { kind: "ready"; browsers: LinkedBrowser[] } | { kind: "failed"; message: string };

export function BrowserList() {
  const { state, place, dropped } = useBrowserKeys();
  const [listing, setListing] = useState<Listing>({ kind: "loading" });
  const [confirming, setConfirming] = useState<LinkedBrowser | null>(null);
  const [busy, setBusy] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const token = state.kind === "linked" ? state.keys.token : null;
  const ready = state.kind !== "checking";

  const load = useCallback(
    () =>
      api<{ browsers: LinkedBrowser[] }>("/api/web/browsers", token ? { headers: { [BROWSER_HEADER]: token } } : {}).then(
        ({ browsers }) => setListing({ kind: "ready", browsers }),
        (error: unknown) => setListing({ kind: "failed", message: errorMessage(error) }),
      ),
    [token],
  );

  useEffect(() => {
    if (!ready) return;
    let live = true;
    api<{ browsers: LinkedBrowser[] }>("/api/web/browsers", token ? { headers: { [BROWSER_HEADER]: token } } : {}).then(
      ({ browsers }) => {
        if (live) setListing({ kind: "ready", browsers });
      },
      (error: unknown) => {
        if (live) setListing({ kind: "failed", message: errorMessage(error) });
      },
    );
    return () => {
      live = false;
    };
  }, [ready, token]);

  const unlink = async (browser: LinkedBrowser) => {
    setBusy(true);
    setProblem(null);
    try {
      await unlinkBrowser(browser.id);
      if (browser.current) {
        await wipeVault();
        dropped();
      }
      setConfirming(null);
      setListing((current) => (current.kind === "ready" ? { kind: "ready", browsers: current.browsers.filter((item) => item.id !== browser.id) } : current));
    } catch (error) {
      setProblem(errorMessage(error));
    } finally {
      setBusy(false);
    }
  };

  const linkHere = state.kind === "unlinked" ? (
    <Link href={LINK_BROWSER_HREF} className="btn" data-el="ligar-este-navegador">
      Ligar este {place}
    </Link>
  ) : null;

  if (listing.kind === "loading") {
    return (
      <p className="status-dot wait" role="status" aria-busy="true">
        Carregando os navegadores
      </p>
    );
  }
  if (listing.kind === "failed") {
    return (
      <div className="notice r" role="alert">
        <span className="notice-text">
          <b>Não consegui carregar os navegadores</b>
          <span>{listing.message}</span>
        </span>
        <button type="button" className="btn sm" onClick={() => void load()}>
          Tentar de novo
        </button>
      </div>
    );
  }

  return (
    <div className="browser-list" data-el="navegadores">
      {listing.browsers.length === 0 ? (
        <p className="muted" data-el="nenhum-navegador">
          Nenhum navegador ligado. As suas reuniões cifradas abrem só no app do computador.
        </p>
      ) : (
        <ul className="browser-rows">
          {listing.browsers.map((browser) => (
            <li key={browser.id} className="browser-row" data-el="navegador">
              <span className="browser-row-text">
                <b>{browser.label}</b>
                <span className="muted small">
                  Ligado em {dayMonthLabel(browser.createdAt)}
                  {browser.lastUsedAt ? ` · usado em ${dayMonthTimeLabel(browser.lastUsedAt)}` : ""}
                </span>
              </span>
              {browser.current ? <span className="chip here">Este {place}</span> : null}
              <button type="button" className="btn del" onClick={() => setConfirming(browser)} aria-label={`Desligar ${browser.label}`} data-el="desligar-navegador">
                Desligar
              </button>
            </li>
          ))}
        </ul>
      )}
      {linkHere ? <div className="browser-list-actions">{linkHere}</div> : null}
      {confirming ? (
        <Modal
          title={confirming.current ? `Desligar este ${place}?` : `Desligar ${confirming.label}?`}
          description={
            confirming.current
              ? `A chave sai deste ${place} agora. Para ver as reuniões aqui de novo, ligue com o app do computador.`
              : "Ele perde o acesso às suas reuniões cifradas na próxima vez que abrir o ZumZum."
          }
          dataEl="dialogo-desligar-navegador"
          onClose={() => (busy ? undefined : setConfirming(null))}
          width={440}
        >
          {problem ? (
            <p className="link-browser-error" role="alert">
              {problem}
            </p>
          ) : null}
          <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost" disabled={busy} onClick={() => setConfirming(null)} data-el="cancelar-desligar">
              Cancelar
            </button>
            <button type="button" className="btn del" disabled={busy} onClick={() => void unlink(confirming)} data-el="confirmar-desligar">
              {busy ? "Desligando" : "Desligar"}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
