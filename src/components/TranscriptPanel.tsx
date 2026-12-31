"use client";

import { useEffect, useState } from "react";
import { countLabel, transcriptToPlainText } from "@/lib/format";
import type { MeetingParticipant } from "@/lib/meeting-participants";
import type { MeetingScreenshot } from "@/lib/screenshot-placement";
import { EmptyState } from "./EmptyState";
import { PeopleRow } from "./GroupFace";
import { BackIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, CopyIcon, MicIcon } from "./icons";
import type { ClientLine, ClientSpeaker } from "./meeting-types";
import { NoteNotice } from "./NoteNotice";
import { SpeakerIdentities } from "./SpeakerIdentities";
import { TranscriptLines } from "./TranscriptLines";

export type TranscriptPanelView = "transcript" | "voices";

export const TRANSCRIPT_PANEL_ID = "painel-transcricao";

type TranscriptPanelProps = {
  view: TranscriptPanelView;
  onViewChange: (view: TranscriptPanelView) => void;
  onClose: () => void;
  meetingId: string;
  meetingTitle: string;
  ownerName: string;
  lines: ClientLine[];
  screenshots: MeetingScreenshot[];
  resumedAt?: string[];
  speakers: ClientSpeaker[];
  faces: MeetingParticipant[];
  canReadTranscript: boolean;
  canNameSpeakers: boolean;
  ownsMeeting: boolean;
  emptyTitle: string;
  emptyText: string;
  pendingChunks: number;
  retrying: boolean;
  onRetry: (() => void) | null;
  onPickSpeaker: (speaker: string) => void;
  focusKey?: string | null;
  inline?: boolean;
};

const COPIED_FEEDBACK_MILLISECONDS = 2000;

export function TranscriptPanel(props: TranscriptPanelProps) {
  const { view, lines, speakers, canReadTranscript, canNameSpeakers } = props;
  const [copied, setCopied] = useState(false);
  const [copyFailed, setCopyFailed] = useState(false);
  const canCopy = canReadTranscript && lines.length > 0;
  const unnamedSpeakers = speakers.filter((speaker) => speaker.anonymous && !speaker.confirmed).length;
  const focusKey = props.focusKey ?? null;

  useEffect(() => {
    if (!focusKey || view !== "transcript") return;
    const frame = requestAnimationFrame(() => {
      document.querySelector(`[data-line="${CSS.escape(focusKey)}"]`)?.scrollIntoView({ block: "center" });
    });
    return () => cancelAnimationFrame(frame);
  }, [focusKey, view]);

  async function copy() {
    setCopyFailed(false);
    try {
      await navigator.clipboard.writeText(transcriptToPlainText(props.meetingTitle, lines));
      setCopied(true);
      setTimeout(() => setCopied(false), COPIED_FEEDBACK_MILLISECONDS);
    } catch {
      setCopyFailed(true);
    }
  }

  return (
    <>
      {props.inline ? null : <button type="button" className="note-fade" data-el="fundo-apagado" aria-label="Fechar a transcrição" tabIndex={-1} onClick={props.onClose} />}
      <section
        className={props.inline ? "tpanel inline" : "tpanel"}
        id={props.inline ? undefined : TRANSCRIPT_PANEL_ID}
        role={props.inline ? "region" : "dialog"}
        aria-modal={props.inline ? undefined : "false"}
        aria-labelledby="titulo-do-painel"
        data-el={props.inline ? "transcricao-na-aba" : "painel-transcricao"}
      >
        <div className="tpanel-head">
          {view === "voices" ? (
            <button type="button" className="icon-btn" data-el="voltar-para-transcricao" aria-label="Voltar para a transcrição" onClick={() => props.onViewChange("transcript")}>
              <BackIcon />
            </button>
          ) : null}
          <b id="titulo-do-painel">{view === "voices" ? "Quem falou" : "Transcrição"}</b>
          {view === "transcript" && canCopy ? (
            <button type="button" className="btn ghost xs" data-el="copiar-transcricao" onClick={() => void copy()}>
              <CopyIcon />
              <span aria-live="polite">{copied ? "Copiado" : "Copiar"}</span>
            </button>
          ) : null}
          {props.inline ? null : (
            <button type="button" className="icon-btn" data-el="fechar-transcricao" aria-label="Fechar a transcrição" onClick={props.onClose}>
              <CloseIcon size={16} />
            </button>
          )}
        </div>
        {view === "transcript" && canReadTranscript && speakers.length > 0 ? (
          <div className="tpanel-voices" data-el="quem-falou">
            <PeopleRow people={props.faces} total={speakers.length} />
            <span className="count">{countLabel(speakers.length, "pessoa falou", "pessoas falaram")}</span>
            {unnamedSpeakers > 0 ? (
              <span className="chip w" data-el="vozes-sem-nome">
                {unnamedSpeakers} sem nome
              </span>
            ) : null}
            {canNameSpeakers ? (
              <button type="button" className="link-btn" data-el="corrigir-nomes" onClick={() => props.onViewChange("voices")}>
                Corrigir nomes
                <ChevronRightIcon size={14} />
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="tpanel-body">
          {copyFailed ? (
            <p className="tpanel-note" role="alert">
              Não consegui copiar a transcrição
            </p>
          ) : null}
          {view === "voices" ? (
            <SpeakerIdentities speakers={speakers} canEdit={canNameSpeakers} ownsMeeting={props.ownsMeeting} onPick={props.onPickSpeaker} />
          ) : !canReadTranscript ? (
            <p className="tpanel-note">{props.ownerName} compartilhou só as notas. A transcrição não veio junto.</p>
          ) : (
            <>
              {props.pendingChunks > 0 ? (
                <NoteNotice
                  tone="error"
                  role="alert"
                  dataEl="aviso-parte-sem-texto-painel"
                  title="Parte do áudio ainda não virou texto"
                  detail="O som está guardado, nada se perdeu"
                  action={
                    props.onRetry ? (
                      <button type="button" className="btn" data-el="acao-aviso-parte-sem-texto-painel" disabled={props.retrying} onClick={props.onRetry}>
                        Tentar de novo
                      </button>
                    ) : null
                  }
                />
              ) : null}
              {lines.length === 0 ? (
                <EmptyState icon={<MicIcon />} title={props.emptyTitle} el="transcricao-vazia">
                  {props.emptyText}
                </EmptyState>
              ) : (
                <div className="said-list" data-el="transcricao">
                  <TranscriptLines grouped lines={lines} focusKey={focusKey} onSpeakerClick={canNameSpeakers ? props.onPickSpeaker : undefined} meetingId={props.meetingId} screenshots={props.screenshots} resumedAt={props.resumedAt} />
                </div>
              )}
            </>
          )}
        </div>
      </section>
    </>
  );
}

export function TranscriptPill({ open, onToggle }: { open: boolean; onToggle: () => void }) {
  return (
    <div className="sound-pill hide-mobile" data-el="som-da-reuniao">
      <button
        type="button"
        className={open ? "sound-btn on" : "sound-btn"}
        data-el="abrir-transcricao"
        aria-label="Transcrição"
        aria-expanded={open}
        aria-controls={open ? TRANSCRIPT_PANEL_ID : undefined}
        onClick={onToggle}
      >
        <span className="meter" aria-hidden="true">
          <b />
          <b />
          <b />
          <b />
        </span>
        <span className="sound-label">Transcrição</span>
        <span className={open ? "sound-chev" : "sound-chev up"} aria-hidden="true">
          <ChevronDownIcon />
        </span>
      </button>
    </div>
  );
}
