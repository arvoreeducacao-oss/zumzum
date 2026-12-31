"use client";

import { type ReactNode, useState } from "react";
import { SettingsStatusContext, type SettingsStatus, useLegacySettingsAnchor, useReportSettingsStatus } from "../../SettingsDialog";
import { PhoneBack } from "../note/NoteTopBar";
import { OfflineLine } from "../OfflineLine";
import { PHONE_ACCOUNT_HREF } from "../PhoneHeader";

type PhonePaneProps = { title: string; description?: ReactNode; dataEl: string; legacySegment?: string | null; action?: ReactNode; children: ReactNode };

export function PhonePane({ title, description, dataEl, legacySegment = null, action, children }: PhonePaneProps) {
  const [status, setStatus] = useState<SettingsStatus | null>(null);
  useLegacySettingsAnchor(legacySegment);
  const tone = status?.on ? " good" : status?.warn ? " warn" : "";
  const detail = status?.description ?? description;
  return (
    <main className="ph-page reading ph-push ph-pane" data-el={dataEl}>
      <header className="ph-nav">
        <PhoneBack href={PHONE_ACCOUNT_HREF} label="Voltar" />
        {action}
      </header>
      <div className="ph-head">
        <h1 data-el="titulo-painel">{title}</h1>
        {status ? (
          <p className="ph-state" data-el="estado">
            <i className={`ph-dot${tone}`} aria-hidden="true" />
            {status.label}
          </p>
        ) : null}
        {detail ? <p>{detail}</p> : null}
      </div>
      <OfflineLine />
      <SettingsStatusContext.Provider value={setStatus}>
        <div className="ph-pane-body">{children}</div>
      </SettingsStatusContext.Provider>
    </main>
  );
}

export function PhonePaneStatus(status: SettingsStatus) {
  useReportSettingsStatus(status);
  return null;
}
