"use client";

import Link from "next/link";
import { PhoneIcon } from "../PhoneIcon";
import { useBackTo } from "../use-back";

type NoteTopBarProps = { onShare: (() => void) | null; onMenu: (() => void) | null; menuOpen: boolean };

export function PhoneBack({ href, label }: { href: string; label: string }) {
  const goBack = useBackTo(href);
  return (
    <Link href={href} className="ph-back ph-glass" aria-label={label} data-el="voltar" onClick={goBack}>
      <PhoneIcon name="caret-left" />
    </Link>
  );
}

export function NoteTopBar({ onShare, onMenu, menuOpen }: NoteTopBarProps) {
  return (
    <header className="ph-nav">
      <PhoneBack href="/" label="Voltar" />
      {onShare || onMenu ? (
        <div className="ph-pill ph-glass">
          {onShare ? (
            <button type="button" className="ph-hit" aria-label="Compartilhar" data-el="compartilhar-celular" onClick={onShare}>
              <PhoneIcon name="export" />
            </button>
          ) : null}
          {onMenu ? (
            <button type="button" className="ph-hit" aria-label="Mais opções" aria-haspopup="menu" aria-expanded={menuOpen} data-el="mais-opcoes" onClick={onMenu}>
              <PhoneIcon name="dots-three" size={28} />
            </button>
          ) : null}
        </div>
      ) : null}
    </header>
  );
}

export function WaitingTopBar({ shares = false }: { shares?: boolean }) {
  return (
    <header className="ph-nav">
      <PhoneBack href="/" label="Voltar" />
      <div className="ph-pill ph-glass" aria-hidden="true">
        {shares ? (
          <span className="ph-hit">
            <PhoneIcon name="export" />
          </span>
        ) : null}
        <span className="ph-hit">
          <PhoneIcon name="dots-three" size={28} />
        </span>
      </div>
    </header>
  );
}
