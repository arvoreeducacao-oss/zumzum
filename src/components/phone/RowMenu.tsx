"use client";

import Link from "next/link";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { MeetingAccessKind } from "@/lib/meeting-access";
import type { PhoneRow, RowHit } from "@/lib/phone-row";
import { useDialogKeyboard } from "../use-dialog-keyboard";
import { MeetingRowContent } from "./MeetingRowContent";
import type { PhoneIconName } from "./icon-paths";
import { PhoneIcon } from "./PhoneIcon";
import { useCloseOnBack } from "./use-close-on-back";

const EDGE_PX = 12;
const GAP_PX = 8;
const AUDIENCE_ICONS: Record<MeetingAccessKind, PhoneIconName> = { private: "lock", team: "users-three", people: "user-plus", link: "link-simple" };

type RowMenuProps = { row: PhoneRow; hit: RowHit | null; top: number; onClose: () => void; onCopy: () => void; onFolder: () => void; onDelete: () => void; onRestore: (() => void) | null };

export function RowMenu({ row, hit, top, onClose, onCopy, onFolder, onDelete, onRestore }: RowMenuProps) {
  const liftRef = useRef<HTMLDivElement>(null);
  const menuRef = useRef<HTMLDivElement>(null);
  const audienceId = useId();
  const [place, setPlace] = useState({ lift: top, menu: top });
  useDialogKeyboard(menuRef, onClose);
  useCloseOnBack(onClose);

  useLayoutEffect(() => {
    const lift = liftRef.current?.offsetHeight ?? 0;
    const menu = menuRef.current?.offsetHeight ?? 0;
    const room = window.innerHeight - EDGE_PX - menu - GAP_PX - lift;
    const start = Math.max(EDGE_PX, Math.min(top - 3, room));
    setPlace({ lift: start, menu: start + lift + GAP_PX });
  }, [top]);

  return (
    <>
      <button type="button" className="ph-dim" aria-label="Fechar as opções" tabIndex={-1} onClick={onClose} />
      <div ref={liftRef} className="ph-lift" style={{ top: place.lift }} aria-hidden="true">
        <div className="ph-row">
          <MeetingRowContent row={row} preview={null} hit={hit} />
        </div>
      </div>
      <div ref={menuRef} className="ph-menu" style={{ top: place.menu }} role="menu" aria-label={`Opções da reunião ${row.title}`} aria-describedby={onRestore ? undefined : audienceId} data-el="opcoes-da-nota">
        {onRestore ? (
          <button type="button" role="menuitem" data-el="opcao-restaurar" onClick={onRestore}>
            <PhoneIcon name="arrow-clockwise" />
            Restaurar
          </button>
        ) : (
          <>
            <p id={audienceId} className="who" data-el="quem-ve">
              <PhoneIcon name={AUDIENCE_ICONS[row.audience.kind]} size={18} />
              <span className="ph-cut">{row.audience.label}</span>
            </p>
            {row.canShare ? (
              <Link href={`/n/${row.id}?compartilhar=1`} role="menuitem" data-el="opcao-compartilhar">
                <PhoneIcon name="export" />
                Compartilhar
              </Link>
            ) : null}
            <button type="button" role="menuitem" data-el="opcao-copiar-link" onClick={onCopy}>
              <PhoneIcon name="link-simple" />
              Copiar link
            </button>
            <button type="button" role="menuitem" data-el="opcao-pasta" onClick={onFolder}>
              <PhoneIcon name="folder" />
              Guardar em pasta
            </button>
            {row.isOwner && row.status?.kind !== "recording" ? (
              <>
                <hr />
                <button type="button" className="no" role="menuitem" data-el="opcao-excluir" onClick={onDelete}>
                  <PhoneIcon name="trash" />
                  Excluir
                </button>
              </>
            ) : null}
          </>
        )}
      </div>
    </>
  );
}
