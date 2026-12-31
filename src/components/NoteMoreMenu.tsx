"use client";

import { useEffect, useId, useRef, useState } from "react";
import { CopyIcon, MoreIcon, TrashIcon } from "./icons";

const COPIED_FEEDBACK_MILLISECONDS = 2000;

export function MoreMenu({ children }: { children: (close: () => void) => React.ReactNode }) {
  const menuId = useId();
  const anchorRef = useRef<HTMLDivElement>(null);
  const buttonRef = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (event: MouseEvent) => {
      if (!anchorRef.current?.contains(event.target as Node)) setOpen(false);
    };
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      event.stopPropagation();
      setOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener("mousedown", onPointerDown);
    document.addEventListener("keydown", onKeyDown, true);
    return () => {
      document.removeEventListener("mousedown", onPointerDown);
      document.removeEventListener("keydown", onKeyDown, true);
    };
  }, [open]);

  return (
    <div className="more-anchor" ref={anchorRef}>
      <button
        ref={buttonRef}
        type="button"
        className={open ? "icon-btn top-more on" : "icon-btn top-more"}
        data-el="mais-opcoes"
        aria-label="Mais opções"
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? menuId : undefined}
        onClick={() => setOpen((current) => !current)}
      >
        <MoreIcon />
      </button>
      {open ? (
        <div className="row-menu note-menu" id={menuId} role="menu" aria-label="Mais opções" data-el="menu-mais-opcoes">
          {children(() => setOpen(false))}
        </div>
      ) : null}
    </div>
  );
}

type CopyMenuItemProps = { label: string; dataEl: string; disabled?: boolean; onCopy: () => Promise<boolean>; close: () => void };

export function CopyMenuItem({ label, dataEl, disabled = false, onCopy, close }: CopyMenuItemProps) {
  const [copied, setCopied] = useState(false);

  async function copy() {
    if (!(await onCopy())) {
      close();
      return;
    }
    setCopied(true);
    setTimeout(close, COPIED_FEEDBACK_MILLISECONDS);
  }

  return (
    <button type="button" className="menu-opt" role="menuitem" data-el={dataEl} disabled={disabled} onClick={() => void copy()}>
      <CopyIcon />
      <span aria-live="polite">{copied ? "Copiado" : label}</span>
    </button>
  );
}

type NoteMoreMenuProps = {
  copyLabel: string;
  canCopy: boolean;
  onCopy: () => Promise<boolean>;
  canDelete: boolean;
  deleteBlockedReason: string | null;
  onDelete: () => void;
};

export function NoteMoreMenu({ copyLabel, canCopy, onCopy, canDelete, deleteBlockedReason, onDelete }: NoteMoreMenuProps) {
  return (
    <MoreMenu>
      {(close) => (
        <>
          <CopyMenuItem label={copyLabel} dataEl="opcao-copiar" disabled={!canCopy} onCopy={onCopy} close={close} />
          {canDelete ? <DeleteMenuItem blockedReason={deleteBlockedReason} onDelete={onDelete} close={close} /> : null}
        </>
      )}
    </MoreMenu>
  );
}

type DeleteMenuItemProps = { blockedReason: string | null; onDelete: () => void; close: () => void };

export function DeleteMenuItem({ blockedReason, onDelete, close }: DeleteMenuItemProps) {
  return (
    <>
      <div className="sep" />
      <button
        type="button"
        className="menu-opt del"
        role="menuitem"
        data-el="opcao-excluir"
        disabled={blockedReason !== null}
        title={blockedReason ?? undefined}
        onClick={() => {
          close();
          onDelete();
        }}
      >
        <TrashIcon />
        Excluir
      </button>
    </>
  );
}
