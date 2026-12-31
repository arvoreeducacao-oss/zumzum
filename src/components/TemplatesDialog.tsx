"use client";

import { usePathname, useRouter } from "next/navigation";
import { type ReactNode, useId, useRef } from "react";
import { CloseIcon } from "./icons";
import { useDialogKeyboard } from "./use-dialog-keyboard";

const TEMPLATES_PATH = "/modelos";

type Props = { overlay: boolean; children: ReactNode };

export function TemplatesDialog({ overlay, children }: Props) {
  const pathname = usePathname();
  if (pathname !== TEMPLATES_PATH) return null;
  return <TemplatesDialogContent overlay={overlay}>{children}</TemplatesDialogContent>;
}

function TemplatesDialogContent({ overlay, children }: Props) {
  const router = useRouter();
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement>(null);

  function close() {
    if (overlay) router.back();
    else router.replace("/");
  }

  useDialogKeyboard(dialogRef, close);

  return (
    <div
      className="scrim templates-scrim"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) close();
      }}
    >
      <div ref={dialogRef} className="templates-dialog" role="dialog" aria-modal="true" aria-labelledby={titleId} data-el="dialogo-modelos">
        <header className="templates-head">
          <h2 id={titleId} tabIndex={-1} data-autofocus data-el="titulo-pagina">
            Modelos de nota
          </h2>
          <button type="button" className="icon-btn" aria-label="Fechar" onClick={close} data-el="fechar">
            <CloseIcon size={16} />
          </button>
        </header>
        {children}
      </div>
    </div>
  );
}
