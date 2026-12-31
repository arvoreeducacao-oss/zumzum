"use client";

import Link from "next/link";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api } from "@/lib/client-api";
import { askDesktopApp, DESKTOP_LINKS } from "@/lib/desktop-links";
import { countLabel } from "@/lib/format";
import { Avatar } from "./Avatar";
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FolderIcon,
  HelpIcon,
  HomeIcon,
  InboxIcon,
  LaptopIcon,
  Logo,
  MenuIcon,
  MicIcon,
  NotesIcon,
  PeopleIcon,
  PlusIcon,
  SettingsIcon,
  SignOutIcon,
  TasksIcon,
  TrashIcon,
} from "./icons";
import { FolderNameDialog } from "./FolderNameDialog";
import { SearchBox } from "./SearchBox";
import { LogoutLink } from "./LogoutLink";

export type SidebarFolderLink = { id: string; name: string; color: string; meetingCount: number };

export type SidebarPersonalFolderLink = { id: string; name: string; meetingCount: number };

type SidebarProps = {
  userName: string;
  userEmail: string;
  userInitials: string;
  userAvatarUrl: string | null;
  logoutUrl: string | null;
  sharedCount: number;
  folders: SidebarFolderLink[];
  featuredFolderIds: string[];
  personalFolders: SidebarPersonalFolderLink[];
  desktop: boolean;
  isAdmin: boolean;
};

const VISIBLE_PERSONAL_FOLDERS = 5;

function slugFor(name: string): string {
  return name
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "");
}

function TeamLink({ folder, pathname, onClick }: { folder: SidebarFolderLink; pathname: string; onClick: () => void }) {
  const active = pathname === `/times/${folder.id}`;
  return (
    <Link href={`/times/${folder.id}`} className={active ? "nav on" : "nav"} data-el={`time-${slugFor(folder.name)}`} aria-current={active ? "page" : undefined} onClick={onClick}>
      <PeopleIcon size={14} />
      <span className="label">{folder.name}</span>
      <span className="n">{folder.meetingCount}</span>
    </Link>
  );
}

function PersonalFolderLink({ folder, pathname, onClick }: { folder: SidebarPersonalFolderLink; pathname: string; onClick: () => void }) {
  const active = pathname === `/pastas/${folder.id}`;
  return (
    <Link href={`/pastas/${folder.id}`} className={active ? "nav on" : "nav"} data-el={`pasta-${slugFor(folder.name)}`} aria-current={active ? "page" : undefined} onClick={onClick}>
      <FolderIcon size={14} />
      <span className="label">{folder.name}</span>
      <span className="n">{folder.meetingCount}</span>
    </Link>
  );
}

function MoreToggle({ open, label, controls, dataEl, onToggle }: { open: boolean; label: string; controls: string; dataEl: string; onToggle: () => void }) {
  return (
    <button type="button" className="nav muted" data-el={dataEl} aria-expanded={open} aria-controls={controls} onClick={onToggle}>
      <span className={open ? "chev open" : "chev"} aria-hidden="true">
        <ChevronRightIcon size={14} />
      </span>
      <span className="label">{label}</span>
    </button>
  );
}

function useRevealedGroup(activeHiddenId: string | null): [boolean, (open: boolean) => void] {
  const [open, setOpen] = useState(activeHiddenId !== null);
  const [revealedId, setRevealedId] = useState(activeHiddenId);
  if (activeHiddenId !== revealedId) {
    setRevealedId(activeHiddenId);
    if (activeHiddenId !== null) setOpen(true);
  }
  return [open, setOpen];
}

function useScrollEdges() {
  const listRef = useRef<HTMLDivElement>(null);
  const [edges, setEdges] = useState({ above: false, below: false });

  useEffect(() => {
    const list = listRef.current;
    if (!list) return;
    const measure = () => {
      const above = list.scrollTop > 1;
      const below = list.scrollTop + list.clientHeight < list.scrollHeight - 1;
      setEdges((current) => (current.above === above && current.below === below ? current : { above, below }));
    };
    const observer = new ResizeObserver(measure);
    observer.observe(list);
    if (list.firstElementChild) observer.observe(list.firstElementChild);
    list.addEventListener("scroll", measure, { passive: true });
    return () => {
      observer.disconnect();
      list.removeEventListener("scroll", measure);
    };
  }, []);

  return { listRef, edges };
}

function AccountMenu({
  userName,
  userEmail,
  userInitials,
  userAvatarUrl,
  logoutUrl,
}: {
  userName: string;
  userEmail: string;
  userInitials: string;
  userAvatarUrl: string | null;
  logoutUrl: string | null;
}) {
  const [open, setOpen] = useState(false);
  const wrapRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") setOpen(false);
    };
    document.addEventListener("pointerdown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("pointerdown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  return (
    <div className="account" ref={wrapRef}>
      {open ? (
        <div className="account-menu" role="menu" aria-label="Sua conta" data-el="menu-da-conta">
          <div className="who">
            <b>{userName}</b>
            <span>{userEmail}</span>
          </div>
          {logoutUrl ? (
            <>
              <div className="sep" />
              <LogoutLink href={logoutUrl} className="item del" role="menuitem">
                <SignOutIcon />
                Sair
              </LogoutLink>
            </>
          ) : null}
        </div>
      ) : null}
      <button type="button" className="account-btn" data-el="conta" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(!open)}>
        <Avatar initials={userInitials} avatarUrl={userAvatarUrl} className="av g" />
        <span className="label" title={userName}>
          {userName}
        </span>
        <span className={open ? "chev up" : "chev"} aria-hidden="true">
          <ChevronDownIcon />
        </span>
      </button>
    </div>
  );
}

export function Sidebar({
  userName,
  userEmail,
  userInitials,
  userAvatarUrl,
  logoutUrl,
  sharedCount,
  folders,
  featuredFolderIds,
  personalFolders,
  desktop,
  isAdmin,
}: SidebarProps) {
  const pathname = usePathname();
  const router = useRouter();
  const searchParams = useSearchParams();
  const [creatingFolder, setCreatingFolder] = useState(false);
  const [open, setOpen] = useState(false);
  const { listRef, edges } = useScrollEdges();
  const view = searchParams.get("v");
  const onHome = pathname === "/";
  const onNote = pathname.startsWith("/n/");
  const query = onHome ? (searchParams.get("q") ?? "").trim() : "";
  const close = () => setOpen(false);

  const featuredFolders = featuredFolderIds.flatMap((id) => folders.filter((folder) => folder.id === id));
  const otherFolders = folders.filter((folder) => !featuredFolderIds.includes(folder.id));
  const [othersOpen, setOthersOpen] = useRevealedGroup(otherFolders.find((folder) => pathname === `/times/${folder.id}`)?.id ?? null);

  const shownPersonalFolders = personalFolders.length > VISIBLE_PERSONAL_FOLDERS + 1 ? personalFolders.slice(0, VISIBLE_PERSONAL_FOLDERS) : personalFolders;
  const hiddenPersonalFolders = personalFolders.slice(shownPersonalFolders.length);
  const [morePersonalOpen, setMorePersonalOpen] = useRevealedGroup(hiddenPersonalFolders.find((folder) => pathname === `/pastas/${folder.id}`)?.id ?? null);

  const onTrash = pathname === "/lixeira" || pathname === "/configuracoes/lixeira";
  const onSettings = pathname.startsWith("/configuracoes") && !onTrash;
  const homeActive = onHome && !view && !query;

  async function createFolder(name: string) {
    const created = await api<{ id: string }>("/api/personal-folders", { body: { name } });
    setCreatingFolder(false);
    close();
    router.push(`/pastas/${created.id}`);
    router.refresh();
  }

  return (
    <>
      {onNote ? null : (
        <div className="mobile-top">
          <SearchBox
            variant="mobile"
            onOpen={close}
            leading={
              <button type="button" className="m-ib" data-el="abrir-menu" aria-label="Abrir o menu" aria-expanded={open} onClick={() => setOpen(true)}>
                <MenuIcon />
              </button>
            }
            trailing={
              <Link href="/configuracoes/voce" className="m-ib" data-el="conta-celular" aria-label={`Sua conta, ${userName}`}>
                <Avatar initials={userInitials} avatarUrl={userAvatarUrl} className="av g" />
              </Link>
            }
          />
        </div>
      )}
      {open ? <button type="button" className="side-scrim" aria-label="Fechar o menu" onClick={close} /> : null}
      <aside className={open ? "side open" : "side"} data-el="sidebar">
        <Link href="/" className="brand" data-el="marca" onClick={close}>
          <Logo size={24} />
          <span className="brand-name">ZumZum</span>
        </Link>
        <SearchBox onOpen={close} />
        <nav className="side-scroll" aria-label="Navegação" data-el="area-rolavel">
          {edges.above ? <span className="side-fade top" data-el="aviso-de-rolagem-topo" aria-hidden="true" /> : null}
          <div className="side-list" ref={listRef}>
            <div className="side-list-inner">
              <Link href="/" className={homeActive ? "nav on" : "nav"} data-el="nav-inicio" aria-current={homeActive ? "page" : undefined} onClick={close}>
                <HomeIcon />
                <span className="label">Início</span>
              </Link>
              <Link href="/?v=compartilhadas" className={onHome && view === "compartilhadas" ? "nav on" : "nav"} data-el="nav-compartilhadas" onClick={close}>
                <InboxIcon />
                <span className="label">Compartilhadas comigo</span>
                <span className="n">{sharedCount}</span>
              </Link>
              <Link href="/tarefas" className={pathname === "/tarefas" ? "nav on" : "nav"} data-el="nav-tarefas" onClick={close}>
                <TasksIcon />
                <span className="label">Minhas tarefas</span>
              </Link>
              <Link href="/ditado" className={pathname === "/ditado" ? "nav on" : "nav"} data-el="nav-ditado" onClick={close}>
                <MicIcon />
                <span className="label">Ditado</span>
              </Link>
              <div className="side-cap" data-el="pastas-pessoais">
                <span className="cap">Pastas</span>
                <button type="button" className="icon-btn sm" data-el="nova-pasta" aria-label="Nova pasta" title="Nova pasta" onClick={() => setCreatingFolder(true)}>
                  <PlusIcon />
                </button>
              </div>
              {shownPersonalFolders.map((folder) => (
                <PersonalFolderLink key={folder.id} folder={folder} pathname={pathname} onClick={close} />
              ))}
              {hiddenPersonalFolders.length > 0 && morePersonalOpen ? (
                <div id="outras-pastas" style={{ display: "contents" }}>
                  {hiddenPersonalFolders.map((folder) => (
                    <PersonalFolderLink key={folder.id} folder={folder} pathname={pathname} onClick={close} />
                  ))}
                </div>
              ) : null}
              {hiddenPersonalFolders.length > 0 ? (
                <MoreToggle
                  open={morePersonalOpen}
                  label={morePersonalOpen ? "Mostrar menos" : `Mais ${countLabel(hiddenPersonalFolders.length, "pasta", "pastas")}`}
                  controls="outras-pastas"
                  dataEl="pastas-mais"
                  onToggle={() => setMorePersonalOpen(!morePersonalOpen)}
                />
              ) : null}
              <div className="side-cap" data-el="times">
                <span className="cap">Times</span>
              </div>
              {folders.length === 0 ? <p className="side-empty">Você ainda não está em nenhum time.</p> : null}
              {featuredFolders.map((folder) => (
                <TeamLink key={folder.id} folder={folder} pathname={pathname} onClick={close} />
              ))}
              {otherFolders.length > 0 && othersOpen ? (
                <div id="outros-times" style={{ display: "contents" }}>
                  {otherFolders.map((folder) => (
                    <TeamLink key={folder.id} folder={folder} pathname={pathname} onClick={close} />
                  ))}
                </div>
              ) : null}
              {otherFolders.length > 0 ? (
                <MoreToggle
                  open={othersOpen}
                  label={othersOpen ? "Mostrar menos" : `Mais ${countLabel(otherFolders.length, "time", "times")}`}
                  controls="outros-times"
                  dataEl="outros-times"
                  onToggle={() => setOthersOpen(!othersOpen)}
                />
              ) : null}
              {isAdmin ? (
                <Link href="/times" className={pathname === "/times" ? "nav on" : "nav muted"} data-el="nav-times" onClick={close}>
                  <span className="label">Gerenciar times</span>
                </Link>
              ) : null}
            </div>
          </div>
          {edges.below ? <span className="side-fade" data-el="aviso-de-rolagem" aria-hidden="true" /> : null}
        </nav>
        <div className="side-foot" data-el="atalhos">
          <Link href="/modelos" className={pathname === "/modelos" ? "icon-btn on" : "icon-btn"} data-el="nav-modelos" aria-label="Modelos de nota" title="Modelos de nota" onClick={close}>
            <NotesIcon />
            <span className="foot-label">Modelos de nota</span>
          </Link>
          <Link href="/configuracoes" className={onSettings ? "icon-btn on" : "icon-btn"} data-el="nav-configuracoes" aria-label="Configurações" title="Configurações" onClick={close}>
            <SettingsIcon />
            <span className="foot-label">Configurações</span>
          </Link>
          <Link href="/lixeira" className={onTrash ? "icon-btn on" : "icon-btn"} data-el="nav-lixeira" aria-label="Lixeira" title="Lixeira" onClick={close}>
            <TrashIcon />
            <span className="foot-label">Lixeira</span>
          </Link>
          <Link href="/?tour=1" className="icon-btn" data-el="nav-tour" aria-label="Como o ZumZum funciona" title="Como o ZumZum funciona" onClick={close}>
            <HelpIcon />
            <span className="foot-label">Como o ZumZum funciona</span>
          </Link>
          {desktop ? (
            <button type="button" className="icon-btn" data-el="nav-app" aria-label="App no computador" title="App no computador" onClick={() => askDesktopApp(DESKTOP_LINKS.settings)}>
              <LaptopIcon />
              <span className="foot-label">App no computador</span>
            </button>
          ) : null}
        </div>
        <AccountMenu userName={userName} userEmail={userEmail} userInitials={userInitials} userAvatarUrl={userAvatarUrl} logoutUrl={logoutUrl} />
      </aside>
      {creatingFolder ? (
        <FolderNameDialog title="Nova pasta" description="Só você vê suas pastas." submitLabel="Criar pasta" dataEl="dialogo-nova-pasta" onSubmit={createFolder} onClose={() => setCreatingFolder(false)} />
      ) : null}
    </>
  );
}
