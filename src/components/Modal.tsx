"use client";

import { useId, useRef } from "react";
import { CloseIcon } from "./icons";
import { useCloseOnBack } from "./phone/use-close-on-back";
import { useOnPhoneScreen } from "./phone-screen";
import { useDialogKeyboard } from "./use-dialog-keyboard";

type ModalProps = {
  title: string;
  description?: string;
  dataEl: string;
  onClose: () => void;
  children: React.ReactNode;
  width?: number;
};

export function Modal({ title, description, dataEl, onClose, children, width }: ModalProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);
  const onPhone = useOnPhoneScreen();
  useDialogKeyboard(dialogRef, onClose);
  useCloseOnBack(onClose, onPhone);

  return (
    <div
      className="scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) onClose();
      }}
    >
      <div
        ref={dialogRef}
        className="dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={description ? descriptionId : undefined}
        data-el={dataEl}
        style={width ? { width } : undefined}
      >
        <h2 id={titleId}>{title}</h2>
        {description ? (
          <p className="muted" id={descriptionId}>
            {description}
          </p>
        ) : null}
        {children}
        {onPhone ? (
          <button type="button" className="dialog-close" aria-label="Fechar" data-autofocus data-el="fechar-dialogo" onClick={onClose}>
            <CloseIcon size={20} />
          </button>
        ) : null}
      </div>
    </div>
  );
}
