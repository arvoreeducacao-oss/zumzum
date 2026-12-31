"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import type { MeetingAccess } from "@/lib/meeting-access";
import { FolderChoices } from "./FolderPicker";
import { GroupFace } from "./GroupFace";
import { BackIcon, FolderIcon, LinkIcon, LockIcon, MoreIcon, ShareIcon, TrashIcon } from "./icons";
import type { ClientPersonalFolder } from "./meeting-types";
import { Modal } from "./Modal";

type MeetingRowMenuProps = { meetingId: string; title: string; isOwner: boolean; canShare: boolean; access: MeetingAccess };

type View = "options" | "folders";

const LONG_PRESS_MILLISECONDS = 450;
const LONG_PRESS_SLOP_PX = 10;

function AccessHeader({ access }: { access: MeetingAccess }) {
  return (
    <div className="who" data-el="quem-tem-acesso">
      {(access.kind === "team" || access.kind === "people") && access.people.length > 0 ? (
        <GroupFace people={access.people} total={access.peopleTotal} />
      ) : (
        <span className="ic" aria-hidden="true">
          {access.kind === "link" ? <LinkIcon /> : <LockIcon />}
        </span>
      )}
      <span className="tx">
        <b>{access.label}</b>
        <small>{access.detail}</small>
      </span>
    </div>
  );
}

export function MeetingRowMenu({ meetingId, title, isOwner, canShare, access }: MeetingRowMenuProps) {
  const router = useRouter();
  const menuId = useId();
  const anchorRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const [view, setView] = useState<View>("options");
  const [copied, setCopied] = useState(false);
  const [folders, setFolders] = useState<ClientPersonalFolder[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown);
    };
  }, [open]);

  useEffect(() => {
    const row = anchorRef.current?.parentElement;
    if (!row) return;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let origin: { x: number; y: number } | null = null;
    let swallowClick = false;
    const cancel = () => {
      if (timer) clearTimeout(timer);
      timer = null;
      origin = null;
    };
    const onTouchStart = (event: TouchEvent) => {
      swallowClick = false;
      const touch = event.touches[0];
      if (!touch || event.touches.length > 1 || anchorRef.current?.contains(event.target as Node)) return;
      origin = { x: touch.clientX, y: touch.clientY };
      timer = setTimeout(() => {
        timer = null;
        swallowClick = true;
        setView("options");
        setError(null);
        setOpen(true);
      }, LONG_PRESS_MILLISECONDS);
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!origin || !touch) return;
      if (Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) > LONG_PRESS_SLOP_PX) cancel();
    };
    const onClick = (event: MouseEvent) => {
      if (!swallowClick) return;
      swallowClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    const onContextMenu = (event: MouseEvent) => {
      if (window.matchMedia("(pointer: coarse)").matches) event.preventDefault();
    };
    row.addEventListener("touchstart", onTouchStart, { passive: true });
    row.addEventListener("touchmove", onTouchMove, { passive: true });
    row.addEventListener("touchend", cancel);
    row.addEventListener("touchcancel", cancel);
    row.addEventListener("click", onClick, true);
    row.addEventListener("contextmenu", onContextMenu);
    return () => {
      cancel();
      row.removeEventListener("touchstart", onTouchStart);
      row.removeEventListener("touchmove", onTouchMove);
      row.removeEventListener("touchend", cancel);
      row.removeEventListener("touchcancel", cancel);
      row.removeEventListener("click", onClick, true);
      row.removeEventListener("contextmenu", onContextMenu);
    };
  }, []);

  function toggle() {
    setView("options");
    setError(null);
    setOpen((current) => !current);
  }

  async function copyLink() {
    try {
      await navigator.clipboard.writeText(`${window.location.origin}/n/${meetingId}`);
      setCopied(true);
      setTimeout(() => setCopied(false), 2000);
    } catch {
      setError("Não consegui copiar o link. Selecione o link e copie à mão.");
    }
  }

  async function showFolders() {
    setView("folders");
    setError(null);
    if (folders) return;
    try {
      const answer = await api<{ folders: ClientPersonalFolder[] }>(`/api/personal-folders?meetingId=${encodeURIComponent(meetingId)}`, { method: "GET" });
      setFolders(answer.folders);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function moveToTrash() {
    setDeleting(true);
    try {
      await api(`/api/meetings/${meetingId}`, { method: "DELETE" });
      setConfirming(false);
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setConfirming(false);
      setOpen(true);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="row-actions" ref={anchorRef}>
      <button
        ref={buttonRef}
        type="button"
        className="icon-btn row-more"
        data-el="reuniao-mais"
        aria-label={`Opções da nota ${title || "Sem título"}`}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={toggle}
      >
        <MoreIcon />
      </button>
      {open ? <button type="button" className="m-scrim only-mobile" aria-label="Fechar as opções" tabIndex={-1} onClick={() => setOpen(false)} /> : null}
      {open && view === "options" ? (
        <div className="row-menu" id={menuId} role="menu" aria-label="Opções da nota" data-el="opcoes-da-nota">
          <span className="m-sheet-grab only-mobile" aria-hidden="true" />
          <div className="m-sheet-head only-mobile">
            <b>{title || "Sem título"}</b>
            <span>{access.label}</span>
          </div>
          <AccessHeader access={access} />
          <div className="sep" />
          {canShare ? (
            <Link href={`/n/${meetingId}?compartilhar=1`} className="menu-opt" role="menuitem" data-el="opcao-compartilhar">
              <ShareIcon />
              Compartilhar
            </Link>
          ) : null}
          <button type="button" className="menu-opt" role="menuitem" data-el="opcao-copiar-link" onClick={() => void copyLink()}>
            <LinkIcon />
            <span aria-live="polite">{copied ? "Link copiado" : "Copiar link"}</span>
          </button>
          <button type="button" className="menu-opt" role="menuitem" data-el="opcao-pasta" onClick={() => void showFolders()}>
            <FolderIcon />
            Guardar em pasta
          </button>
          {isOwner ? (
            <>
              <div className="sep" />
              <button
                type="button"
                className="menu-opt del"
                role="menuitem"
                data-el="opcao-excluir"
                onClick={() => {
                  setOpen(false);
                  setConfirming(true);
                }}
              >
                <TrashIcon />
                Excluir
              </button>
            </>
          ) : null}
          {error ? (
            <p className="row-menu-note error" role="alert">
              {error}
            </p>
          ) : null}
        </div>
      ) : null}
      {open && view === "folders" ? (
        <div className="row-menu folders" id={menuId} role="dialog" aria-label="Guardar em pasta" data-el="escolher-pastas">
          <span className="m-sheet-grab only-mobile" aria-hidden="true" />
          <div className="back">
            <button type="button" className="icon-btn" aria-label="Voltar às opções" onClick={() => setView("options")}>
              <BackIcon />
            </button>
            <b>Guardar em pasta</b>
          </div>
          {folders ? (
            <FolderChoices meetingId={meetingId} choices={folders} onChoicesChange={(update) => setFolders((current) => update(current ?? []))} autoFocus />
          ) : error ? (
            <p className="row-menu-note error" role="alert">
              {error}
            </p>
          ) : (
            <p className="row-menu-note">Carregando suas pastas</p>
          )}
        </div>
      ) : null}
      {confirming ? (
        <Modal
          title="Excluir esta reunião?"
          description={`"${title || "Sem título"}" sai da sua lista e da de quem tinha acesso. Ela fica na lixeira, de onde você pode restaurar.`}
          dataEl="dialogo-excluir-reuniao"
          onClose={() => setConfirming(false)}
          width={440}
        >
          <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost" data-el="cancelar-exclusao" onClick={() => setConfirming(false)}>
              Cancelar
            </button>
            <button type="button" className="btn del" data-el="confirmar-exclusao" disabled={deleting} onClick={() => void moveToTrash()}>
              {deleting ? "Excluindo" : "Excluir reunião"}
            </button>
          </div>
        </Modal>
      ) : null}
    </div>
  );
}
