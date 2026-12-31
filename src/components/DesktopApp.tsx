"use client";

import Link from "next/link";
import { useSyncExternalStore } from "react";
import type { DownloadOption } from "@/lib/app-releases";
import { DownloadIcon } from "./icons";
import { NoteNotice } from "./NoteNotice";

type DownloadLink = DownloadOption & { href: string };

type Props = { version: string | null; options: DownloadLink[]; serverTranscribes: boolean };

type Detected = "mac" | "windows" | "linux-deb" | "linux-rpm" | "linux" | "other";

const INSTALL: Record<DownloadOption["id"], (name: string) => string> = {
  "mac-arm64": () => "Abra o arquivo e arraste o ZumZum para Aplicativos.",
  "mac-x64": () => "Abra o arquivo e arraste o ZumZum para Aplicativos.",
  "windows-x64": () => "Abra o instalador. Se o Windows avisar que protegeu o computador, clique em \"Mais informações\" e depois em \"Executar assim mesmo\". Ele instala só para o seu usuário, sem pedir senha de administrador.",
  "linux-deb": (name) => `Abra o arquivo com dois cliques, ou rode: sudo apt install ./${name}`,
  "linux-rpm": (name) => `Rode: sudo dnf install ./${name}`,
  "linux-appimage": (name) => `Não instala. Libere e abra o arquivo: chmod +x ${name}`,
};

function detect(userAgent: string, platform: string): Detected {
  if (/Macintosh|Mac OS X/i.test(userAgent) || /^Mac/i.test(platform)) return "mac";
  if (/Windows/i.test(userAgent) || /^Win/i.test(platform)) return "windows";
  if (!/Linux|X11/i.test(userAgent) || /Android/i.test(userAgent)) return "other";
  if (/Fedora|Red Hat|SUSE|CentOS/i.test(userAgent)) return "linux-rpm";
  if (/Ubuntu|Debian|Mint/i.test(userAgent)) return "linux-deb";
  return "linux";
}

function optionsFor(detected: Detected, options: DownloadLink[]): DownloadLink[] {
  if (detected === "other") return [];
  if (detected === "mac") return options.filter((option) => option.id.startsWith("mac"));
  if (detected === "windows") return options.filter((option) => option.id.startsWith("windows"));
  const linux = options.filter((option) => option.id.startsWith("linux"));
  if (detected !== "linux-rpm") return linux;
  return [...linux.filter((option) => option.id === "linux-rpm"), ...linux.filter((option) => option.id !== "linux-rpm")];
}

const subscribeNever = () => () => {};

export function DesktopAppStatus({ connectedCount }: { connectedCount: number }) {
  if (connectedCount === 0) return null;
  return (
    <section className="settings-card" data-el="app-computador">
      <NoteNotice
        tone="ok"
        role="status"
        dataEl="app-conectado"
        title="App conectado"
        detail={connectedCount === 1 ? "1 computador grava para esta conta" : `${connectedCount} computadores gravam para esta conta`}
      />
    </section>
  );
}

export function DesktopApp({ version, options, serverTranscribes }: Props) {
  const detected = useSyncExternalStore<Detected>(
    subscribeNever,
    () => detect(navigator.userAgent, navigator.platform || ""),
    () => "other",
  );

  const forMe = optionsFor(detected, options);
  const others = options.filter((option) => !forMe.includes(option));

  return (
    <section className="settings-card" data-el="baixar-app">
      <b className="settings-card-title">Baixar o app</b>
      {!version ? (
        <p className="settings-card-hint" data-el="app-indisponivel">
          Nenhuma versão do app está publicada neste servidor ainda.
        </p>
      ) : (
        <>
          <p className="settings-card-hint">
            {serverTranscribes
              ? `Versão ${version}. O app grava o microfone e o som do sistema e manda o áudio para o ZumZum transcrever, como a gravação pelo navegador. O áudio é apagado do servidor depois de virar texto.`
              : `Versão ${version}. O app grava o microfone e o som do sistema, transcreve com a sua chave da ElevenLabs e manda só o texto para cá.`}
          </p>
          {forMe.length === 0 ? (
            <p className="settings-card-hint">O app existe para Mac, Windows e Linux. Abra esta página num deles para baixar.</p>
          ) : (
            <ul className="downloads" data-el="downloads-app">
              {forMe.map((option, index) => (
                <li key={option.id}>
                  <a className={index === 0 ? "btn primary" : "btn"} href={option.href} data-el={`baixar-${option.id}`}>
                    <DownloadIcon size={14} />
                    Baixar para {option.label}
                  </a>
                  <span className="small">
                    <span className="muted">{option.hint}</span>
                    <br />
                    {INSTALL[option.id](option.name)}
                  </span>
                </li>
              ))}
            </ul>
          )}
          {detected === "mac" ? (
            <p className="settings-card-hint settings-gap">Não sabe qual é o seu? No menu da maçã, abra &quot;Sobre este Mac&quot;: se aparecer &quot;Chip Apple&quot;, é Apple Silicon.</p>
          ) : null}
          {others.length > 0 ? (
            <details className="settings-more">
              <summary>Outros sistemas</summary>
              <ul className="small">
                {others.map((option) => (
                  <li key={option.id}>
                    <a href={option.href}>{option.label}</a> · {option.hint}. {INSTALL[option.id](option.name)}
                  </li>
                ))}
              </ul>
            </details>
          ) : null}
        </>
      )}

      <div className="settings-steps" data-el="passos-app">
        <div className="step">
          <span className="k">1</span>
          <div>
            <b>Instale e abra o app.</b>
            <p className="settings-card-hint">
              No Mac, a primeira abertura é bloqueada porque o app ainda não tem a assinatura da Apple. Abra Ajustes do Sistema, Privacidade e Segurança, e clique em &quot;Abrir Mesmo Assim&quot;. Na primeira gravação, o app pede o microfone e a gravação do som do sistema. No macOS 13 e no 14.1 ou anterior, o som do sistema entra pela permissão de gravação de tela.
            </p>
            <p className="settings-card-hint">No Windows, o som do sistema entra sem pedir permissão.</p>
            <p className="settings-card-hint">No Linux, o som do sistema vem do PipeWire ou do PulseAudio, sem pedir permissão.</p>
          </div>
        </div>
        <div className="step">
          <span className="k">2</span>
          <div>
            <b>Com o app aberto, clique em Conectar o app.</b>
            <p className="settings-card-hint">A página entrega a chave para o app sozinha, ou mostra para você colar.</p>
          </div>
          <Link className="btn sm" href="/configuracoes/app?conectar=1" replace scroll={false} data-el="conectar-app">
            Conectar o app
          </Link>
        </div>
        <div className="step">
          <span className="k">3</span>
          {serverTranscribes ? (
            <div>
              <b>Pronto: não precisa de chave nenhuma.</b>
              <p className="settings-card-hint">As versões até a 0.2.0 ainda pedem a chave da ElevenLabs em Ajustes; atualize o app para gravar sem ela.</p>
            </div>
          ) : (
            <div>
              <b>Em Ajustes do app, cole a sua chave da ElevenLabs.</b>
              <p className="settings-card-hint">Sem ela, o app não grava. A chave fica no cofre do sistema e não vem para cá.</p>
            </div>
          )}
        </div>
      </div>
    </section>
  );
}
