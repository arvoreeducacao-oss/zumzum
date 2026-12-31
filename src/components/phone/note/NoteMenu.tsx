"use client";

import { useRef } from "react";
import { useDialogKeyboard } from "../../use-dialog-keyboard";
import type { PhoneIconName } from "../icon-paths";
import { PhoneIcon } from "../PhoneIcon";
import { useCloseOnBack } from "../use-close-on-back";

export type NoteMenuItem = { id: string; icon: PhoneIconName; label: string; count?: number; opens?: boolean; run: () => void };

type NoteMenuProps = { items: NoteMenuItem[]; label?: string; deleteLabel?: string; onDelete: (() => void) | null; onClose: () => void };

export function NoteMenu({ items, label = "Opções da reunião", deleteLabel = "Excluir", onDelete, onClose }: NoteMenuProps) {
  const menuRef = useRef<HTMLDivElement>(null);
  useDialogKeyboard(menuRef, onClose);
  useCloseOnBack(onClose);
  const choose = (run: () => void) => () => {
    onClose();
    run();
  };
  return (
    <>
      <button type="button" className="ph-dim soft" aria-label="Fechar as opções" tabIndex={-1} onClick={onClose} />
      <div ref={menuRef} className="ph-menu from-top" role="menu" aria-label={label} data-el="menu-da-nota">
        {items.map((item) => (
          <button key={item.id} type="button" role="menuitem" aria-haspopup={item.opens ? "dialog" : undefined} data-el={item.id} onClick={choose(item.run)}>
            <PhoneIcon name={item.icon} />
            <span className="ph-grow">{item.label}</span>
            {item.opens ? (
              <em className="ph-num">
                {item.count ?? null}
                <PhoneIcon name="caret-right" size={16} />
              </em>
            ) : null}
          </button>
        ))}
        {onDelete ? (
          <>
            {items.length > 0 ? <hr /> : null}
            <button type="button" className="no" role="menuitem" data-el="excluir-reuniao" onClick={choose(onDelete)}>
              <PhoneIcon name="trash" />
              {deleteLabel}
            </button>
          </>
        ) : null}
      </div>
    </>
  );
}
