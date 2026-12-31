"use client";

import type { ReactNode } from "react";
import type { JoinKind } from "@/lib/calendar/agenda-items";
import { haptic } from "@/lib/haptics";
import { scheduledFor } from "@/lib/phone-agenda";
import { peopleLine, type PhonePerson } from "@/lib/phone-row";
import type { PhoneIconName } from "../icon-paths";
import { OfflineLine } from "../OfflineLine";
import { PhoneFaceRow } from "../PhoneFaces";
import { PhoneIcon } from "../PhoneIcon";

const CALL_BUTTON: Record<JoinKind, string> = { meet: "Entrar no Meet", zoom: "Entrar no Zoom", teams: "Entrar no Teams" };

type PrepScreenProps = { dataEl: string; waiting?: boolean; bar: ReactNode; when: ReactNode; title: ReactNode; details: ReactNode; appRecords: boolean; notes: ReactNode; foot: ReactNode; children?: ReactNode };

export function PrepScreen({ dataEl, waiting = false, bar, when, title, details, appRecords, notes, foot, children }: PrepScreenProps) {
  return (
    <main className="ph-page reading ph-push prep" aria-busy={waiting || undefined} data-el={dataEl}>
      {bar}
      <header className="ph-head">
        <p className="ph-num" data-el="quando">
          {when}
        </p>
        <h1 data-el="titulo">{title}</h1>
      </header>
      <OfflineLine />
      <div className="ph-group-box">
        {details}
        {appRecords ? (
          <div className="ph-op" data-el="comeca-sozinho">
            <PhoneIcon name="laptop" />
            <span className="ph-grow">
              O app do computador grava sozinho
              <small>Quando a chamada abrir nele</small>
            </span>
          </div>
        ) : null}
      </div>
      <section className="ph-own">{notes}</section>
      <div className="ph-veil" aria-hidden="true" />
      <div className="ph-foot">{foot}</div>
      {children}
    </main>
  );
}

export function PrepWhen({ startsAt, endsAt, now }: { startsAt: string; endsAt: string; now: Date }) {
  const { span, soon } = scheduledFor(startsAt, endsAt, now);
  return (
    <>
      {span}
      {soon ? (
        <>
          {" · "}
          <b>{soon}</b>
        </>
      ) : null}
    </>
  );
}

function guestsLabel(guests: PhonePerson[]): string {
  return peopleLine(guests) || "Só você no convite";
}

type PrepDetailProps = { icon: PhoneIconName; label: ReactNode; value?: ReactNode; name?: string; dataEl?: string; onOpen?: () => void };

export function PrepDetail({ icon, label, value, name, dataEl, onOpen }: PrepDetailProps) {
  const content = (
    <>
      <PhoneIcon name={icon} />
      <span className="ph-grow">{label}</span>
      <em>
        {value}
        <PhoneIcon name="caret-right" size={14} />
      </em>
    </>
  );
  if (!onOpen) return <div className="ph-op">{content}</div>;
  return (
    <button type="button" className="ph-op" aria-haspopup="dialog" aria-label={name} data-el={dataEl} onClick={onOpen}>
      {content}
    </button>
  );
}

export function PrepGuests({ guests, onOpen }: { guests: PhonePerson[]; onOpen?: () => void }) {
  const label = guestsLabel(guests);
  return <PrepDetail icon="users" label={<span className="ph-cut">{label}</span>} value={<PhoneFaceRow people={guests} />} name={`Quem vai participar: ${label}`} dataEl="participantes" onOpen={onOpen} />;
}

export function CallButton({ joinUrl, joinKind }: { joinUrl: string; joinKind: JoinKind }) {
  return (
    <a href={joinUrl} target="_blank" rel="noopener noreferrer" className="ph-bt ph-glass" data-el="link-da-reuniao" onClick={() => haptic("tap")}>
      <PhoneIcon name="video-camera-fill" size={21} />
      {CALL_BUTTON[joinKind]}
    </a>
  );
}

export function RecordLabel() {
  return (
    <>
      <PhoneIcon name="microphone-fill" size={24} />
      Gravar
    </>
  );
}
