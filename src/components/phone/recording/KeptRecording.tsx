"use client";

import Link from "next/link";
import { type AppRecording, refusalReason } from "@/lib/app-recorder";
import { clockTime, durationLabel, relativeDayPrefix, shortDayLabel } from "@/lib/format";
import type { PhoneRow } from "@/lib/phone-row";
import { sealedTitle } from "@/lib/sealed-view";
import { PhoneIcon } from "../PhoneIcon";
import { meetingPath, usePhoneRecorder } from "./PhoneRecorder";

export function KeptRecording({ recording, row }: { recording: AppRecording; row: PhoneRow | null }) {
  const { offline, retry, discard } = usePhoneRecorder();
  const startedAt = new Date(recording.startedAt).toISOString();
  const title = row?.title ?? sealedTitle(startedAt);
  const refused = recording.refused !== null;
  const status = refused ? { tone: "bad", text: "O ZumZum não recebeu" } : offline ? { tone: "warn", text: "Vai quando a internet voltar" } : { tone: "info", text: "Enviando" };
  const reason = refused ? refusalReason(recording.refused ?? "") : null;
  const content = (
    <>
      <span className="ph-kept" aria-hidden="true">
        <PhoneIcon name="microphone-fill" size={20} />
      </span>
      <span className="ph-grow">
        <span className="t">
          <b className="ph-cut">{title}</b>
          <i className="ph-num">{relativeDayPrefix(startedAt) === "Hoje" ? clockTime(startedAt) : shortDayLabel(startedAt)}</i>
        </span>
        <span className="u ph-cut">{durationLabel(recording.recordedMs / 1000)}</span>
        <span className="v">
          <i className={`ph-dot ${status.tone}`} aria-hidden="true" />
          <span className="ph-cut">{status.text}</span>
        </span>
        {reason ? <span className="why">{reason}</span> : null}
      </span>
    </>
  );
  return (
    <li className="ph-li" data-el="gravacao-neste-celular">
      {recording.meetingId && !refused ? (
        <Link href={meetingPath(recording.meetingId)} className="ph-row">
          {content}
        </Link>
      ) : (
        <div className="ph-row">{content}</div>
      )}
      {refused ? (
        <div className="ph-kept-acts">
          <button type="button" className="ph-chip" aria-label={`Tentar mandar de novo: ${title}`} data-el="tentar-mandar" onClick={() => retry(recording.id)}>
            <span>Tentar de novo</span>
          </button>
          <button type="button" className="ph-chip" aria-label={`Apagar a gravação: ${title}`} data-el="apagar-gravacao" onClick={() => discard(recording.id)}>
            <span>Apagar</span>
          </button>
        </div>
      ) : null}
    </li>
  );
}
