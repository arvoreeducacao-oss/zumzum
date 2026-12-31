"use client";

import { type PointerEvent, type ReactNode, useId, useRef, useState } from "react";
import { useDialogKeyboard } from "../use-dialog-keyboard";
import { PhoneIcon } from "./PhoneIcon";
import { useCloseOnBack } from "./use-close-on-back";

const CLOSE_DRAG_PX = 90;

type PhoneSheetProps = { title: string; note?: ReactNode; dataEl: string; onBack?: () => void; onClose: () => void; children: ReactNode };

export function PhoneSheet({ title, note, dataEl, onBack, onClose, children }: PhoneSheetProps) {
  const titleId = useId();
  const sheetRef = useRef<HTMLElement>(null);
  const startRef = useRef<number | null>(null);
  const [offset, setOffset] = useState<number | null>(null);
  useDialogKeyboard(sheetRef, onClose);
  useCloseOnBack(onBack ?? onClose);

  const grab = (event: PointerEvent<HTMLDivElement>) => {
    if (event.target instanceof Element && event.target.closest("button")) return;
    startRef.current = event.clientY;
    event.currentTarget.setPointerCapture(event.pointerId);
    setOffset(0);
  };
  const drag = (event: PointerEvent<HTMLDivElement>) => {
    if (startRef.current !== null) setOffset(Math.max(0, event.clientY - startRef.current));
  };
  const release = () => {
    if (startRef.current === null) return;
    startRef.current = null;
    if ((offset ?? 0) > CLOSE_DRAG_PX) onClose();
    else setOffset(null);
  };

  return (
    <>
      <button type="button" className="ph-dim" aria-label="Fechar" tabIndex={-1} onClick={onClose} />
      <section
        ref={sheetRef}
        className={offset === null ? "ph-sheet" : "ph-sheet drag"}
        style={offset ? { transform: `translateY(${offset}px)` } : undefined}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        data-el={dataEl}
      >
        <div className="ph-grab" onPointerDown={grab} onPointerMove={drag} onPointerUp={release} onPointerCancel={release}>
          <header className={onBack ? "back" : undefined}>
            {onBack ? (
              <button type="button" className="ph-hit" aria-label="Voltar" data-el="voltar-na-folha" onClick={onBack}>
                <PhoneIcon name="caret-left" size={20} />
              </button>
            ) : null}
            <div className="ph-grow">
              <h2 id={titleId}>{title}</h2>
              {note ? <p>{note}</p> : null}
            </div>
            <button type="button" className="ph-hit" aria-label="Fechar" data-el="fechar-folha" onClick={onClose}>
              <PhoneIcon name="x" size={20} />
            </button>
          </header>
        </div>
        <div className="in">{children}</div>
      </section>
    </>
  );
}
