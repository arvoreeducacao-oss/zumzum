"use client";

import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import { createContext, type ReactNode, useCallback, useContext, useEffect, useId, useRef, useState, useSyncExternalStore } from "react";
import { isSettingsPath, legacyAnchorTarget, SETTINGS_ITEMS, type SettingsGroup, type SettingsItemSlug, settingsHref, settingsItem } from "@/lib/settings-items";
import { Avatar } from "./Avatar";
import { AgentIcon, BackIcon, CalendarIcon, ChartIcon, CloseIcon, DownloadIcon, GlobeIcon, KeyIcon, LaptopIcon, LockIcon, MicIcon, PuzzleIcon, QuoteIcon, ShareIcon } from "./icons";
import { useDialogKeyboard } from "./use-dialog-keyboard";

export type SettingsStatus = { label: string; on: boolean; warn?: boolean; description?: ReactNode };

export const SettingsStatusContext = createContext<((status: SettingsStatus) => void) | null>(null);

export function useReportSettingsStatus(status: SettingsStatus) {
  const report = useContext(SettingsStatusContext);
  const { label, on, warn, description } = status;
  useEffect(() => {
    report?.({ label, on, warn, description });
  }, [report, label, on, warn, description]);
}

export function useLegacySettingsAnchor(legacySegment: string | null) {
  const router = useRouter();
  useEffect(() => {
    if (legacySegment === null) return;
    const target = legacyAnchorTarget(legacySegment, window.location.hash);
    if (target)
      router.replace(`${settingsHref(target)}${window.location.search}`, {
        scroll: false,
      });
  }, [legacySegment, router]);
}

const mountedDialogs = { page: 0, overlay: 0 };
const dialogListeners = new Set<() => void>();

function subscribeDialogs(listener: () => void) {
  dialogListeners.add(listener);
  return () => {
    dialogListeners.delete(listener);
  };
}

function useMountedDialog(kind: keyof typeof mountedDialogs | null) {
  useEffect(() => {
    if (kind === null) return;
    mountedDialogs[kind] += 1;
    for (const listener of dialogListeners) listener();
    return () => {
      mountedDialogs[kind] -= 1;
      for (const listener of dialogListeners) listener();
    };
  }, [kind]);
}

function useDialogMounted(kind: keyof typeof mountedDialogs) {
  return useSyncExternalStore(
    subscribeDialogs,
    () => mountedDialogs[kind] > 0,
    () => false,
  );
}

type Props = {
  item: SettingsItemSlug;
  status: SettingsStatus | null;
  explicit: boolean;
  legacySegment: string | null;
  overlay: boolean;
  attention: SettingsItemSlug[];
  showsAdmin: boolean;
  hiddenItems?: SettingsItemSlug[];
  user: {
    name: string;
    email: string;
    initials: string;
    avatarUrl: string | null;
  };
  children: ReactNode;
};

const ITEM_ICONS: Record<Exclude<SettingsItemSlug, "voce">, ReactNode> = {
  gravacao: <MicIcon />,
  aviso: <QuoteIcon />,
  compartilhar: <ShareIcon />,
  agenda: <CalendarIcon />,
  extensao: <PuzzleIcon />,
  app: <LaptopIcon />,
  browsers: <GlobeIcon />,
  celular: <LockIcon />,
  assistente: <AgentIcon />,
  "chave-de-ia": <KeyIcon />,
  granola: <DownloadIcon />,
  uso: <ChartIcon />,
};

const GROUP_LABELS: Record<Exclude<SettingsGroup, "account">, string> = {
  meetings: "Reuniões",
  connections: "Conexões",
  admin: "Administração",
};

export function SettingsDialog(props: Props) {
  const pathname = usePathname();
  const overlayOpen = useDialogMounted("overlay");
  useMountedDialog(props.overlay ? null : "page");
  if (!isSettingsPath(pathname)) return null;
  if (!props.overlay && overlayOpen) return null;
  return <SettingsDialogContent {...props} />;
}

function SettingsDialogContent({ item, status, explicit, legacySegment, overlay, attention, showsAdmin, hiddenItems = [], user, children }: Props) {
  const router = useRouter();
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const current = settingsItem(item);
  const [reported, setReported] = useState<{
    item: SettingsItemSlug;
    status: SettingsStatus;
  } | null>(null);
  const shownStatus = reported?.item === item ? reported.status : status;
  const reportStatus = useCallback((next: SettingsStatus) => setReported({ item, status: next }), [item]);
  const overPage = useDialogMounted("page");
  useMountedDialog(overlay ? "overlay" : null);

  function close() {
    if (overlay && !overPage) router.back();
    else router.replace("/");
  }

  useDialogKeyboard(dialogRef, close);

  useLegacySettingsAnchor(legacySegment);

  const navLink = (slug: SettingsItemSlug, content: ReactNode, className: string) => (
    <Link
      key={slug}
      href={settingsHref(slug)}
      replace
      scroll={false}
      className={slug === item ? `${className} on` : className}
      aria-current={slug === item ? "page" : undefined}
      data-el={`nav-${slug}`}
    >
      {content}
    </Link>
  );

  return (
    <div
      className="scrim settings-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div
        ref={dialogRef}
        className={explicit ? "settings-dialog showing-pane" : "settings-dialog"}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        data-el="modal-configuracoes"
      >
        <nav className="settings-menu" aria-label="Configurações" data-el="menu-configuracoes">
          <div className="settings-menu-top">
            <b className="settings-menu-title">Configurações</b>
            <button type="button" className="icon-btn" aria-label="Fechar" onClick={close} data-el="fechar-menu">
              <CloseIcon />
            </button>
          </div>
          {navLink(
            "voce",
            <>
              <Avatar initials={user.initials} avatarUrl={user.avatarUrl} className="av g" />
              <span className="settings-account">
                <b>{user.name}</b>
                <span>{user.email}</span>
              </span>
            </>,
            "settings-account-link",
          )}
          {(Object.keys(GROUP_LABELS) as (keyof typeof GROUP_LABELS)[]).filter((group) => group !== "admin" || showsAdmin).map((group) => (
            <div key={group} className="settings-group">
              <div className="cap">{GROUP_LABELS[group]}</div>
              {SETTINGS_ITEMS.filter((entry) => entry.group === group && !hiddenItems.includes(entry.slug)).map((entry) =>
                navLink(
                  entry.slug,
                  <>
                    {ITEM_ICONS[entry.slug as Exclude<SettingsItemSlug, "voce">]}
                    <span className="label">{entry.label}</span>
                    {attention.includes(entry.slug) ? <span className="nav-attention" role="img" aria-label="Falta configurar" data-el={`ponto-${entry.slug}`} /> : null}
                  </>,
                  "nav",
                ),
              )}
            </div>
          ))}
        </nav>
        <section className="settings-pane" data-el={`painel-${item}`}>
          <header className="settings-pane-head">
            <Link href="/configuracoes" replace scroll={false} className="icon-btn settings-back" aria-label="Voltar para a lista" data-el="voltar">
              <BackIcon />
            </Link>
            <div className="settings-pane-title">
              <div className="settings-pane-name">
                <h2 id={titleId} data-el="titulo-painel">
                  {current.label}
                </h2>
                {shownStatus ? (
                  <span className={shownStatus.on ? "chip g" : shownStatus.warn ? "chip w" : "chip"} data-el="estado">
                    {shownStatus.label}
                  </span>
                ) : null}
              </div>
              <p className="muted" id={descriptionId}>
                {shownStatus?.description ?? current.description}
              </p>
            </div>
            <button type="button" className="icon-btn" aria-label="Fechar" onClick={close} data-el="fechar">
              <CloseIcon />
            </button>
          </header>
          <SettingsStatusContext.Provider value={reportStatus}>
            <div className="settings-pane-body">{children}</div>
          </SettingsStatusContext.Provider>
        </section>
      </div>
    </div>
  );
}
