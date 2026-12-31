"use client";

import { useId, useLayoutEffect, useRef, useState } from "react";
import { errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import type { NoteParticipant } from "@/lib/meeting-participants";
import type { PreparedEvent } from "@/lib/meeting-prep";
import { FolderChoices } from "../../FolderPicker";
import type { ClientFolder, ClientPersonalFolder } from "../../meeting-types";
import { GROW_FROM_RECORD_BUTTON, type NewRecording } from "../../RecorderProvider";
import { useMeetingPrep } from "../../use-meeting-prep";
import { audienceOf, foldersLabel } from "../note/NoteHead";
import { NoteMenu } from "../note/NoteMenu";
import { NoteTopBar } from "../note/NoteTopBar";
import { PeopleSheet } from "../note/PeopleSheet";
import { PhoneSheet } from "../PhoneSheet";
import { usePhoneToast } from "../PhoneToast";
import { OnEndSheet } from "../recording/OnEndSheet";
import { usePhoneRecorder } from "../recording/PhoneRecorder";
import { useNow } from "../use-now";
import { CallButton, PrepDetail, PrepGuests, PrepScreen, PrepWhen, RecordLabel } from "./PrepParts";

const TICK_MS = 20_000;

type Sheet = "menu" | "people" | "on-end" | "folder";

type PhonePrepProps = {
  event: PreparedEvent;
  participants: NoteParticipant[];
  teams: Pick<ClientFolder, "id" | "name" | "memberCount" | "isPublic">[];
  initialOnEnd: { chosen: boolean; folderId: string };
  initialFolders: ClientPersonalFolder[];
  initialNotes: string;
  appRecords: boolean;
  serverNow: string;
};

export function PhonePrep({ event, participants, teams, initialOnEnd, initialFolders, initialNotes, appRecords, serverNow }: PhonePrepProps) {
  const recorder = usePhoneRecorder();
  const toast = usePhoneToast();
  const now = useNow(serverNow, TICK_MS);
  const notesId = useId();
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const { onEndFolderId, folderChoices, setFolderChoices, notes, setNotes, saveFailed, changeOnEnd, holdFolder, readyToRecord } = useMeetingPrep({ event, initialOnEnd, initialFolders, initialNotes });
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [preparing, setPreparing] = useState(false);
  const team = teams.find((candidate) => candidate.id === onEndFolderId) ?? null;
  const audience = audienceOf(team ? { visibility: "folder", folderName: team.name } : { visibility: "private", folderName: null });
  const folder = foldersLabel(folderChoices) ?? "Nenhuma";
  const close = () => setSheet(null);

  useLayoutEffect(() => {
    const editor = notesRef.current;
    if (!editor) return;
    editor.style.flexGrow = "0";
    editor.style.height = "auto";
    editor.style.height = `${editor.scrollHeight}px`;
    editor.style.flexGrow = "";
  }, [notes]);

  function start(recording: NewRecording) {
    try {
      sessionStorage.setItem(GROW_FROM_RECORD_BUTTON, "1");
    } catch {}
    recorder.start(recording);
  }

  async function record() {
    haptic("hold");
    setPreparing(true);
    try {
      start(await readyToRecord());
    } catch (caught) {
      haptic("wrong");
      toast({ text: `Não salvei suas notas. ${errorMessage(caught)}`, action: { label: "Gravar assim", run: () => start({ title: event.title, calendarEventId: event.id }) } });
    } finally {
      setPreparing(false);
    }
  }

  async function copyCallLink() {
    try {
      await navigator.clipboard.writeText(event.joinUrl);
      haptic("tap");
      toast({ text: "Link da chamada copiado" });
    } catch {
      haptic("wrong");
      toast({ text: "Não consegui copiar o link." });
    }
  }

  return (
    <PrepScreen
      dataEl="reuniao-marcada"
      bar={<NoteTopBar onShare={null} onMenu={() => setSheet("menu")} menuOpen={sheet === "menu"} />}
      when={<PrepWhen startsAt={event.startsAt} endsAt={event.endsAt} now={now} />}
      title={event.title || "Sem título"}
      details={
        <>
          <PrepGuests guests={participants.filter((person) => !person.isViewer)} onOpen={() => setSheet("people")} />
          <PrepDetail
            icon={audience.icon}
            label="Quem vê ao terminar"
            value={<span className="ph-cut">{audience.label}</span>}
            name={`Quem vê ao terminar: ${audience.label}`}
            dataEl="quem-ve"
            onOpen={() => setSheet("on-end")}
          />
          <PrepDetail icon="folder" label="Pasta" value={<span className="ph-cut">{folder}</span>} name={`Pasta: ${folder}`} dataEl="guardar-em-pasta" onOpen={() => setSheet("folder")} />
        </>
      }
      appRecords={appRecords}
      notes={
        <>
          <h2>
            <label htmlFor={notesId}>Suas notas</label>
          </h2>
          <textarea
            ref={notesRef}
            id={notesId}
            className="ph-write"
            data-el="minhas-notas"
            value={notes}
            maxLength={100000}
            placeholder="Anote o que quer lembrar"
            onChange={(change) => setNotes(change.target.value)}
          />
          <p className="ph-note bad flat" data-el="estado-anotacoes" aria-live="polite">
            {saveFailed ? "Não consegui salvar agora. Tento de novo quando você escrever." : null}
          </p>
        </>
      }
      foot={
        <>
          <CallButton joinUrl={event.joinUrl} joinKind={event.joinKind} />
          {recorder.live === null ? (
            <button type="button" className="ph-bt y" data-el="gravar-agora" disabled={preparing || recorder.asking} aria-busy={preparing || recorder.asking || undefined} onClick={() => void record()}>
              <RecordLabel />
            </button>
          ) : null}
        </>
      }
    >
      {sheet === "menu" ? (
        <NoteMenu
          items={[
            { id: "opcao-copiar-link", icon: "link-simple", label: "Copiar link da chamada", run: () => void copyCallLink() },
            { id: "opcao-ao-terminar", icon: "users-three", label: "Quem vê ao terminar", opens: true, run: () => setSheet("on-end") },
            { id: "opcao-pasta", icon: "folder", label: "Guardar em pasta", opens: true, run: () => setSheet("folder") },
          ]}
          onDelete={null}
          onClose={close}
        />
      ) : null}
      {sheet === "people" ? <PeopleSheet people={participants} upcoming onClose={close} /> : null}
      {sheet === "on-end" ? <OnEndSheet folders={teams} chosen={team?.id ?? null} onChoose={(folderId) => changeOnEnd(folderId ?? "")} onClose={close} /> : null}
      {sheet === "folder" ? (
        <PhoneSheet title="Guardar em pasta" dataEl="escolher-pastas" onClose={close}>
          <div className="ph-folders">
            <FolderChoices onHold={holdFolder} choices={folderChoices} onChoicesChange={setFolderChoices} />
          </div>
        </PhoneSheet>
      ) : null}
    </PrepScreen>
  );
}
