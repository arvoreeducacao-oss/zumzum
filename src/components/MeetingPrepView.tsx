"use client";

import Link from "next/link";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { CALL_NAMES, callAddress } from "@/lib/calendar/call-place";
import { errorMessage } from "@/lib/client-api";
import { meetingStartLabel } from "@/lib/format";
import type { NoteParticipant } from "@/lib/meeting-participants";
import type { PreparedEvent } from "@/lib/meeting-prep";
import { FolderPicker } from "./FolderPicker";
import { CameraIcon, ChevronDownIcon, ClockIcon, ExternalIcon, LaptopIcon, LockIcon, PeopleIcon } from "./icons";
import { MeetingParticipants } from "./MeetingParticipants";
import type { ClientPersonalFolder } from "./meeting-types";
import { useRecorder } from "./RecorderProvider";
import { useMeetingPrep } from "./use-meeting-prep";

const CLOCK_TICK_MILLISECONDS = 30_000;

type Team = { id: string; name: string };

type Props = {
  event: PreparedEvent;
  whenLabel: string;
  participants: NoteParticipant[];
  teams: Team[];
  initialOnEnd: { chosen: boolean; folderId: string };
  initialFolders: ClientPersonalFolder[];
  initialNotes: string;
  appRecords: boolean;
  serverNow: string;
};

export function MeetingPrepView({ event, whenLabel, participants, teams, initialOnEnd, initialFolders, initialNotes, appRecords, serverNow }: Props) {
  const recorder = useRecorder();
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const { onEndFolderId, folderChoices, setFolderChoices, notes, setNotes, saveFailed, changeOnEnd, holdFolder, readyToRecord } = useMeetingPrep({ event, initialOnEnd, initialFolders, initialNotes });
  const [error, setError] = useState<string | null>(null);
  const [nowMillis, setNowMillis] = useState(() => Date.parse(serverNow));

  useEffect(() => {
    const timer = setInterval(() => setNowMillis(Date.now()), CLOCK_TICK_MILLISECONDS);
    return () => clearInterval(timer);
  }, []);

  useLayoutEffect(() => {
    const editor = notesRef.current;
    if (!editor) return;
    editor.style.height = "auto";
    editor.style.height = `${editor.scrollHeight}px`;
  }, [notes]);

  async function chooseOnEnd(value: string) {
    setError(null);
    try {
      await changeOnEnd(value);
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function recordNow() {
    setError(null);
    try {
      recorder.openNewRecording(await readyToRecord());
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  const onEndTeam = teams.find((team) => team.id === onEndFolderId) ?? null;
  const start = meetingStartLabel(event.startsAt, new Date(nowMillis));
  const busy = recorder.activeMeetingId !== null || recorder.starting;

  return (
    <main className="main">
      <div className="top recording-top">
        <span className="crumb" data-el="caminho">
          <Link href="/">Próximas reuniões</Link> / <b>{event.title || "Sem título"}</b>
        </span>
        <span className="sp" />
        <label className="sr-only" htmlFor="prep-on-end-folder">
          Quem vê ao terminar
        </label>
        <span className="on-end-field">
          <select id="prep-on-end-folder" className="btn on-end" data-el="quem-ve-ao-terminar" value={onEndFolderId} onChange={(change) => void chooseOnEnd(change.target.value)}>
            <option value="">Ao terminar: só você</option>
            {teams.map((team) => (
              <option key={team.id} value={team.id}>
                Ao terminar: time {team.name}
              </option>
            ))}
          </select>
          <span className="btn on-end-short" aria-hidden="true">
            {onEndTeam ? <PeopleIcon size={14} /> : <LockIcon size={14} />}
            <span className="on-end-short-label">{onEndTeam ? onEndTeam.name : "Só você"}</span>
            <ChevronDownIcon />
          </span>
        </span>
      </div>
      <div className="body">
        <div className="col note">
          <h1 className="prep-title" data-el="titulo">
            {event.title || "Sem título"}
          </h1>
          <div className="note-meta" data-el="meta">
            <span className="note-when" data-el="quando">
              {whenLabel}
            </span>
            <MeetingParticipants people={participants} upcoming />
            <FolderPicker onHold={holdFolder} choices={folderChoices} onChoicesChange={setFolderChoices} />
          </div>
          <div className="prep-call" data-el="onde">
            <CameraIcon />
            <span className="prep-call-text">
              <b>{CALL_NAMES[event.joinKind]}</b>
              <span className="muted small">{callAddress(event.joinUrl)}</span>
            </span>
            <a href={event.joinUrl} target="_blank" rel="noopener noreferrer" className="btn" data-el="link-da-reuniao">
              <ExternalIcon size={14} />
              Entrar na reunião
              <span className="sr-only">, abre em outra aba</span>
            </a>
          </div>
          {error ? (
            <p className="muted small prep-error" role="alert" data-el="erro-acao">
              {error}
            </p>
          ) : null}
          <label className="sr-only" htmlFor="prep-notes">
            Suas anotações
          </label>
          <textarea
            ref={notesRef}
            id="prep-notes"
            className="notes-editor prep-notes"
            data-el="minhas-notas"
            value={notes}
            maxLength={100000}
            onChange={(change) => setNotes(change.target.value)}
            placeholder="Escreva o que você quer lembrar ou perguntar nesta reunião"
          />
          <p className="muted small" data-el="estado-anotacoes" aria-live="polite">
            {saveFailed ? "Não consegui salvar agora. Tento de novo quando você escrever." : null}
          </p>
        </div>
      </div>
      <div className="dock recording-dock" data-el="barra-gravacao">
        <div className="sound-pill prep-bar">
          <span className="prep-bar-text" data-el="comeca-sozinho">
            {appRecords ? <LaptopIcon /> : <ClockIcon />}
            {appRecords ? (
              <span>
                <b>O app começa a gravar</b> quando a chamada abrir
              </span>
            ) : (
              <span>
                <b>{start.lead}</b>
                {start.detail ? (
                  <>
                    , <span className="prep-bar-detail">{start.detail}</span>
                  </>
                ) : null}
              </span>
            )}
          </span>
          <span className="prep-bar-sep" aria-hidden="true" />
          <button type="button" className="btn rec" data-el="gravar-agora" disabled={busy} onClick={() => void recordNow()}>
            <i aria-hidden="true" />
            {recorder.activeMeetingId !== null ? "Já está gravando" : "Gravar agora"}
          </button>
        </div>
      </div>
    </main>
  );
}
