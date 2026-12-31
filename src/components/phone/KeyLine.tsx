"use client";

import Link from "next/link";
import { LINK_BROWSER_HREF } from "../BrowserGate";
import { useBrowserKeys } from "../BrowserKeys";
import { PhoneIcon } from "./PhoneIcon";

export function KeyLine({ needsKey }: { needsKey: boolean }) {
  const { state, reload } = useBrowserKeys();
  if (!needsKey) return null;
  if (state.kind === "unlinked") {
    return (
      <div className="ph-group-box lone">
        <Link href={LINK_BROWSER_HREF} className="ph-op" data-el="ligar-este-navegador">
          <PhoneIcon name="lock" />
          <span className="ph-grow">
            Ligue este celular
            <small>Para abrir as reuniões cifradas</small>
          </span>
          <em>
            <PhoneIcon name="caret-right" size={14} />
          </em>
        </Link>
      </div>
    );
  }
  if (state.kind !== "failed") return null;
  return (
    <div className="ph-group-box lone">
      <button type="button" className="ph-op" data-el="tentar-de-novo" onClick={reload}>
        <PhoneIcon name="arrow-clockwise" />
        <span className="ph-grow">
          Tentar abrir de novo
          <small>Não consegui abrir a chave deste celular</small>
        </span>
      </button>
    </div>
  );
}
