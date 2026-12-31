"use client";

import { useState, useSyncExternalStore } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { SHORTCUT_FILE_PATH, SHORTCUT_TOKEN_LABEL, shareProblemMessage, shortcutCode, type PhonePlatform } from "@/lib/phone-recording";
import { CheckIcon, CloseIcon, CopyIcon, DownloadIcon } from "./icons";
import { NoteNotice } from "./NoteNotice";

type ShortcutEntry = { id: string; label: string; createdAt: string; lastUsedAt: string | null };

type Props = { initialShortcuts: ShortcutEntry[]; serverUrl: string; platform: PhonePlatform; problem: string | null };

type CodeState = { kind: "idle" } | { kind: "creating" } | { kind: "copied" } | { kind: "manual"; code: string };

function describeLastUse(shortcuts: ShortcutEntry[]): string {
  const used = shortcuts.map((entry) => entry.lastUsedAt).filter((value): value is string => value !== null).sort();
  const last = used[used.length - 1];
  if (!last) return "Nenhuma gravação recebida ainda";
  const when = new Intl.DateTimeFormat("pt-BR", { dateStyle: "short", timeStyle: "short", timeZone: "America/Sao_Paulo" }).format(new Date(last));
  return `Última gravação recebida em ${when}`;
}

function subscribeToNothing(): () => void {
  return () => {};
}

function installedAsApp(): boolean {
  return window.matchMedia("(display-mode: standalone)").matches;
}

function openInSafari(path: string): string {
  return `x-safari-${window.location.origin}${path}`;
}

async function copyCode(created: Promise<string>): Promise<boolean> {
  try {
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      await navigator.clipboard.write([new ClipboardItem({ "text/plain": created.then((code) => new Blob([code], { type: "text/plain" })) })]);
      return true;
    }
  } catch {}
  try {
    await navigator.clipboard.writeText(await created);
    return true;
  } catch {
    return false;
  }
}

function HowToRecord({ platform }: { platform: PhonePlatform }) {
  return (
    <ol className="steps-list" data-el="como-gravar">
      <li>{platform === "ios" ? "Abra o Gravador e grave." : "Abra o gravador do celular e grave."} Pode bloquear a tela.</li>
      <li>
        No fim, toque em Compartilhar e escolha <b>{platform === "ios" ? "Mandar pro Aveia" : "ZumZum"}</b>.{platform === "ios" ? " Na primeira vez, cole o código." : null}
      </li>
      <li>{platform === "ios" ? "A nota aparece no início, já escrevendo o resumo." : "A nota abre na hora, já escrevendo o resumo."}</li>
    </ol>
  );
}

function IphoneSetup({ initialShortcuts, serverUrl }: Pick<Props, "initialShortcuts" | "serverUrl">) {
  const [shortcuts, setShortcuts] = useState(initialShortcuts);
  const [code, setCode] = useState<CodeState>({ kind: "idle" });
  const [settingUp, setSettingUp] = useState(initialShortcuts.length === 0);
  const [error, setError] = useState<string | null>(null);
  const connected = shortcuts.length > 0 && !settingUp;
  const installed = useSyncExternalStore(subscribeToNothing, installedAsApp, () => false);

  async function createCode() {
    if (code.kind === "creating") return;
    setError(null);
    setCode({ kind: "creating" });
    const created = api<{ token: string; entry: ShortcutEntry }>("/api/app-tokens", { body: { label: SHORTCUT_TOKEN_LABEL } }).then((answer) => {
      setShortcuts((current) => [answer.entry, ...current]);
      return shortcutCode(serverUrl, answer.token);
    });
    const copied = await copyCode(created);
    try {
      const value = await created;
      setCode(copied ? { kind: "copied" } : { kind: "manual", code: value });
    } catch (caught) {
      setError(errorMessage(caught));
      setCode({ kind: "idle" });
    }
  }

  async function disconnect() {
    setError(null);
    try {
      for (const entry of shortcuts) await api(`/api/app-tokens/${entry.id}`, { method: "DELETE" });
      setShortcuts([]);
      setCode({ kind: "idle" });
      setSettingUp(true);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  const codeReady = code.kind === "copied" || code.kind === "manual";

  return (
    <>
      {error ? <NoteNotice tone="error" role="alert" title={error} /> : null}
      {connected ? (
        <>
          <NoteNotice tone="ok" role="status" dataEl="atalho-ligado" title="O Atalho está ligado" detail={describeLastUse(shortcuts)} />
          <section className="settings-card" data-el="como-gravar-iphone">
            <b className="settings-card-title">Como gravar</b>
            <HowToRecord platform="ios" />
          </section>
          <div className="phone-more">
            <button type="button" className="btn" data-el="instalar-de-novo" onClick={() => setSettingUp(true)}>
              <DownloadIcon />
              Instalar o Atalho de novo
            </button>
            <button type="button" className="btn del" data-el="desligar-atalho" onClick={() => void disconnect()}>
              <CloseIcon />
              Desligar o Atalho
            </button>
          </div>
        </>
      ) : (
        <section className="settings-card" data-el="ligar-atalho">
          <div className="settings-steps phone-steps">
            <div className={codeReady ? "step done" : "step"} data-el="passo-copiar-codigo">
              <span className="k">{codeReady ? <CheckIcon /> : 1}</span>
              <div>
                <b>Copie seu código</b>
                <div className="muted small">Ele liga o Atalho à sua conta. O Atalho pede o código na primeira vez que você mandar um áudio.</div>
                {code.kind === "copied" ? (
                  <div className="phone-copied" data-el="codigo-copiado" role="status">
                    <CheckIcon color="currentColor" />
                    Código copiado
                  </div>
                ) : code.kind === "manual" ? (
                  <>
                    <p className="settings-card-hint">Não consegui copiar sozinho. Segure o dedo no código e copie.</p>
                    <code className="token-box phone-code" data-el="codigo">
                      {code.code}
                    </code>
                  </>
                ) : (
                  <button type="button" className="btn primary phone-action" data-el="copiar-codigo" disabled={code.kind === "creating"} onClick={() => void createCode()}>
                    <CopyIcon />
                    {code.kind === "creating" ? "Gerando o código" : "Copiar código"}
                  </button>
                )}
              </div>
            </div>
            <div className="step" data-el="passo-instalar-atalho">
              <span className="k">2</span>
              <div>
                <b>Instale o Atalho</b>
                <div className="muted small">O Safari baixa o Atalho. Abra o arquivo baixado e toque em Adicionar Atalho.</div>
                <a
                  className={codeReady ? "btn primary phone-action" : "btn phone-action"}
                  href={installed ? openInSafari(SHORTCUT_FILE_PATH) : SHORTCUT_FILE_PATH}
                  data-el="instalar-atalho"
                  aria-disabled={!codeReady}
                  onClick={(event) => {
                    if (!codeReady) event.preventDefault();
                  }}
                >
                  <DownloadIcon />
                  Instalar o Atalho
                </a>
              </div>
            </div>
            <div className="step" data-el="passo-gravar">
              <span className="k">3</span>
              <div>
                <b>Grave pelo Gravador</b>
                <HowToRecord platform="ios" />
              </div>
            </div>
          </div>
          <p className="settings-card-hint phone-tip" data-el="dica">
            Para abrir o Gravador mais rápido, ponha ele na Central de Controle ou no botão de ação do iPhone.
          </p>
        </section>
      )}
    </>
  );
}

function AndroidSetup() {
  const installed = useSyncExternalStore(subscribeToNothing, installedAsApp, () => false);
  return (
    <section className="settings-card" data-el="ligar-android">
      <div className="settings-steps phone-steps">
        <div className={installed ? "step done" : "step"} data-el="passo-instalar-aveia">
          <span className="k">{installed ? <CheckIcon /> : 1}</span>
          <div>
            <b>Instale o ZumZum na tela de início</b>
            <div className="muted small">
              {installed ? "Pronto, o ZumZum já está instalado neste celular." : "No Chrome, abra o menu de três pontos e toque em Instalar app."}
            </div>
          </div>
        </div>
        <div className="step" data-el="passo-gravar">
          <span className="k">2</span>
          <div>
            <b>Grave pelo gravador do celular</b>
            <HowToRecord platform="android" />
          </div>
        </div>
      </div>
    </section>
  );
}

export function ConnectPhone({ initialShortcuts, serverUrl, platform, problem }: Props) {
  const [shown, setShown] = useState<PhonePlatform>(platform);
  return (
    <>
      {problem ? <NoteNotice tone="error" role="alert" dataEl="audio-recusado" title="O áudio não entrou" detail={shareProblemMessage(problem)} /> : null}
      <div className="segmented" role="group" aria-label="Seu celular" data-el="escolher-celular">
        <button type="button" className={shown === "ios" ? "on" : ""} aria-pressed={shown === "ios"} onClick={() => setShown("ios")}>
          iPhone
        </button>
        <button type="button" className={shown === "android" ? "on" : ""} aria-pressed={shown === "android"} onClick={() => setShown("android")}>
          Android
        </button>
      </div>
      {shown === "ios" ? <IphoneSetup initialShortcuts={initialShortcuts} serverUrl={serverUrl} /> : <AndroidSetup />}
    </>
  );
}
