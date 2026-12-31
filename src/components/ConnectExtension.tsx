"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import type { InstallOption } from "@/lib/extension-install";
import { Modal } from "./Modal";
import { NoteNotice, ThinkingDots } from "./NoteNotice";

type Device = { id: string; label: string; createdAt: string; lastUsedAt: string | null };

type Props = { initialDevices: Device[]; email: string; install: InstallOption | null; address: string; olderAddress: string | null };

type Phase = "waiting" | "not-installed" | "sending" | "sent" | "connected" | "disconnected";

const READY_WAIT_MILLISECONDS = 4000;
const SENT_FLAG = "aveia-extension-token-sent";

type ReadyAwareWindow = Window & { aveiaExtensionReady?: boolean };

export function ConnectExtension({ initialDevices, email, install, address, olderAddress }: Props) {
  const [showingManualSteps, setShowingManualSteps] = useState(false);
  const [devices, setDevices] = useState<Device[]>(initialDevices);
  const [phase, setPhase] = useState<Phase>("waiting");
  const [manualToken, setManualToken] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [disconnecting, setDisconnecting] = useState(false);
  const sendingRef = useRef(false);
  const hadDevicesRef = useRef(initialDevices.length > 0);

  const refreshDevices = useCallback(async () => {
    try {
      const payload = await api<{ devices: Device[] }>("/api/devices");
      setDevices(payload.devices);
    } catch {}
  }, []);

  const sendToken = useCallback(
    async (reveal: boolean) => {
      if (sendingRef.current) return;
      sendingRef.current = true;
      setError(null);
      setPhase("sending");
      try {
        const created = await api<{ token: string }>("/api/devices", { body: { label: `Extensão em ${navigator.platform || "navegador"}` } });
        window.postMessage({ type: "aveia-extension-token", token: created.token, email, baseUrl: window.location.origin }, window.location.origin);
        try {
          sessionStorage.setItem(SENT_FLAG, "1");
        } catch {}
        if (reveal) setManualToken(created.token);
        setPhase("sent");
        await refreshDevices();
      } catch (caught) {
        setError(errorMessage(caught));
        setPhase("not-installed");
      } finally {
        sendingRef.current = false;
      }
    },
    [email, refreshDevices],
  );

  useEffect(() => {
    let alreadySent = false;
    try {
      alreadySent = sessionStorage.getItem(SENT_FLAG) === "1";
    } catch {}
    let sawReady = false;
    const onReady = () => {
      if (sawReady) return;
      sawReady = true;
      if (alreadySent && hadDevicesRef.current) {
        setPhase("connected");
        return;
      }
      void sendToken(false);
    };
    const onMessage = (event: MessageEvent) => {
      if (event.source !== window || event.origin !== window.location.origin) return;
      const data = event.data as { type?: string } | null;
      if (!data || typeof data !== "object") return;
      if (data.type === "aveia-extension-ready") onReady();
      if (data.type === "aveia-extension-connected") {
        setManualToken(null);
        setPhase("connected");
        void refreshDevices();
      }
    };
    window.addEventListener("message", onMessage);
    const early = setTimeout(() => {
      if ((window as ReadyAwareWindow).aveiaExtensionReady) onReady();
    }, 0);
    const timeout = setTimeout(() => {
      if (!sawReady) setPhase((current) => (current === "waiting" ? "not-installed" : current));
    }, READY_WAIT_MILLISECONDS);
    return () => {
      window.removeEventListener("message", onMessage);
      clearTimeout(early);
      clearTimeout(timeout);
    };
  }, [sendToken, refreshDevices]);

  async function disconnectAll() {
    setError(null);
    setDisconnecting(true);
    try {
      await Promise.all(devices.map((device) => api(`/api/devices/${device.id}`, { method: "DELETE" })));
      setDevices([]);
      hadDevicesRef.current = false;
      setManualToken(null);
      try {
        sessionStorage.removeItem(SENT_FLAG);
      } catch {}
      setPhase("disconnected");
    } catch (caught) {
      setError(errorMessage(caught));
      await refreshDevices();
    } finally {
      setDisconnecting(false);
    }
  }

  return (
    <>
      <section className="settings-card" data-el="conectar-extensao">
        {phase === "waiting" ? <NoteNotice tone="info" icon={<ThinkingDots />} role="status" title="Procurando a extensão neste navegador" /> : null}
        {phase === "sending" ? <NoteNotice tone="info" icon={<ThinkingDots />} role="status" title="Entregando a chave para a extensão" /> : null}
        {phase === "sent" ? <NoteNotice tone="info" icon={<ThinkingDots />} role="status" title="Chave enviada" detail="Esperando a extensão confirmar." /> : null}
        {phase === "connected" ? (
          <NoteNotice tone="ok" role="status" dataEl="extensao-conectada" title="Extensão conectada" detail="Quando você grava uma reunião do Meet, cada fala sai com o nome de quem falou" />
        ) : null}
        {phase === "disconnected" ? (
          <NoteNotice
            tone="warn"
            role="status"
            dataEl="extensao-desconectada"
            title="Extensão desconectada"
            detail="Ela parou de enviar para o ZumZum em todos os seus navegadores. Para voltar, clique em Conectar agora."
          />
        ) : null}
        {phase === "not-installed" ? (
          <NoteNotice
            tone="warn"
            role="status"
            dataEl="extensao-nao-instalada"
            title="Não encontrei a extensão neste navegador"
            detail={install?.kind === "chrome-store" ? null : "Instale, volte para esta página e ela se conecta sozinha."}
            action={
              olderAddress ? (
                <a className="btn sm" href={`${olderAddress}/configuracoes/extensao`} data-el="extensao-no-endereco-antigo">
                  Abrir em {new URL(olderAddress).host}
                </a>
              ) : null
            }
          >
            {install?.kind === "chrome-store" ? (
              <span data-el="endereco-para-extensao">
                Instale e, quando ela pedir o endereço do ZumZum, informe <code className="copyable">{new URL(address).host}</code>. Se ela já está instalada, confira o endereço nas opções dela.
              </span>
            ) : null}
            {olderAddress ? <span>A extensão que você já usava se conecta em {new URL(olderAddress).host}.</span> : null}
          </NoteNotice>
        ) : null}

        <div className="row wrap" style={{ marginTop: 14 }}>
          {install && install.kind !== "chrome-manual" && phase === "not-installed" ? (
            <a
              className="btn primary"
              href={install.url}
              {...(install.url.startsWith("/") ? {} : { target: "_blank", rel: "noreferrer" })}
              data-el="instalar-extensao"
            >
              Instalar a extensão
            </a>
          ) : null}
          {install?.kind === "chrome-manual" && phase === "not-installed" ? (
            <button type="button" className="btn primary" data-el="instalar-no-chrome" onClick={() => setShowingManualSteps(true)}>
              Instalar no Chrome
            </button>
          ) : null}
          <button type="button" className="btn" data-el="conectar-de-novo" disabled={phase === "sending"} onClick={() => void sendToken(true)}>
            {phase === "connected" ? "Conectar de novo" : "Conectar agora"}
          </button>
          {devices.length > 0 ? (
            <button type="button" className="btn ghost" data-el="desconectar-extensao" disabled={disconnecting} onClick={() => void disconnectAll()}>
              {disconnecting ? "Desconectando" : "Desconectar"}
            </button>
          ) : null}
        </div>

        {manualToken ? (
          <div style={{ marginTop: 14 }}>
            <p className="small muted">Se a extensão não pegar a chave sozinha, cole esta nas opções dela. Ela aparece só agora.</p>
            <p className="token-box" data-el="token" style={{ marginTop: 6 }}>
              {manualToken}
            </p>
          </div>
        ) : null}
        {error ? (
          <div className="notice r" role="alert" style={{ marginTop: 12 }}>
            <span>{error}</span>
          </div>
        ) : null}
      </section>

      {showingManualSteps && install?.kind === "chrome-manual" ? (
        <Modal
          title="Instalar no Chrome"
          description="A extensão está em análise na loja do Chrome. Enquanto a aprovação não sai, dá para instalar à mão em uns dois minutos."
          dataEl="dialogo-instalar-chrome"
          onClose={() => setShowingManualSteps(false)}
          width={560}
        >
          <ol className="steps-list" data-el="passos-instalar-chrome">
            <li>
              <a className="btn primary" href={install.url} data-el="baixar-extensao-chrome">
                Baixar a extensão
              </a>
            </li>
            <li>Descompacte o arquivo baixado. Vai aparecer a pasta <b>aveia-extensao-chrome</b>. Deixe ela num lugar fixo: se a pasta for apagada, a extensão some.</li>
            <li>
              Abra uma aba nova e digite <code className="copyable">chrome://extensions</code> na barra de endereço.
            </li>
            <li>Ligue o <b>Modo do desenvolvedor</b>, no canto de cima à direita.</li>
            <li>
              Clique em <b>Carregar sem compactação</b> e escolha a pasta <b>aveia-extensao-chrome</b>.
            </li>
            <li>Volte para esta página e recarregue. A extensão se conecta sozinha.</li>
          </ol>
          <p className="muted small" style={{ marginTop: 12 }}>
            Quando a loja aprovar, este botão passa a instalar com um clique e você pode remover a versão manual.
          </p>
          <div className="row" style={{ marginTop: 16, justifyContent: "flex-end" }}>
            <button type="button" className="btn" data-el="fechar-instalar-chrome" onClick={() => setShowingManualSteps(false)}>
              Fechar
            </button>
          </div>
        </Modal>
      ) : null}
    </>
  );
}
