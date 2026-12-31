"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { type ReactNode, useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { transcriptToPlainText } from "@/lib/format";
import { haptic } from "@/lib/haptics";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { type GeneratedNotes, notesToPlainText } from "@/lib/notes/schema";
import type { MeetingScreenshot } from "@/lib/screenshot-placement";
import { summaryFailureCopy } from "@/lib/summary-failure";
import { type ProgressStep, SUMMARY_STEP_LABEL, summaryNowCopy } from "@/lib/summary-progress";
import { splitBold } from "../../InlineText";
import type { ClientAccess, ClientLine, ClientMeeting, ClientNote, ClientPersonalFolder, ClientSpeaker, ClientTemplateOption } from "../../meeting-types";
import { NoteItemText, ScreenshotStrip, ScreenshotViewer } from "../../Screenshots";
import { type SpeakerChange, SpeakerDialog } from "../../SpeakerDialog";
import { SUMMARY_ARRIVES_ALONE, TRANSCRIPT_ARRIVES_ALONE } from "../../SummaryProgress";
import { useAskTurns, useRecipes } from "../../use-ask";
import { PhoneIcon } from "../PhoneIcon";
import { usePhoneToast } from "../PhoneToast";
import { useAskView } from "../use-ask-view";
import { AskScreen } from "./AskScreen";
import { FollowUpSheet } from "./FollowUpSheet";
import { NoteCard, type TrailStep } from "./NoteCard";
import { NoteFrame } from "./NoteFrame";
import type { NoteMenuItem } from "./NoteMenu";
import { NoteEmpty, NoteSummary, NoteTextSkeleton } from "./NoteSummary";
import { NoteTabs, type NoteTabId, NOTES_TAB, SUMMARY_TAB, TASKS_TAB, TRANSCRIPT_TAB } from "./NoteTabs";
import { NoteTasks, useTaskMarks } from "./NoteTasks";
import { NoteTranscript } from "./NoteTranscript";
import { sharedByLine, stoppedAlone } from "./note-copy";
import { OwnNotes } from "./OwnNotes";
import type { ShareSetup } from "./ShareSheet";
import { TemplateSheet } from "./TemplateSheet";
import { TitleSheet } from "./TitleSheet";
import { VoicesSheet } from "./VoicesSheet";

const REFRESH_MS = 3000;

type Sheet = "title" | "template" | "email" | "voices";

export type PhoneOpenNoteProps = {
  meeting: ClientMeeting;
  access: ClientAccess;
  note: ClientNote;
  lines: ClientLine[];
  screenshots: MeetingScreenshot[];
  speakers: ClientSpeaker[];
  templates: ClientTemplateOption[];
  personalFolders: ClientPersonalFolder[];
  share: ShareSetup;
  pendingChunks: number;
  retryPendingOnOpen: boolean;
  openShare: boolean;
  when: string;
  participants: NoteParticipant[];
  inactivityMinutes: number | null;
  viewerFirstName: string;
  taskDoneIds: string[];
  taskMineIds: string[];
};

function plain(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .trim();
}

function isForViewer(text: string, viewerFirstName: string): boolean {
  const [first] = splitBold(text);
  return Boolean(first?.bold) && plain(first?.text ?? "") === plain(viewerFirstName);
}

function trailOf(progress: ProgressStep[] | null): TrailStep[] | null {
  if (!progress) return null;
  return [{ label: "Gravada", state: "done" }, ...progress.map((step): TrailStep => ({ label: SUMMARY_STEP_LABEL[step.step], state: step.state }))];
}

export function PhoneOpenNote(props: PhoneOpenNoteProps) {
  const { meeting, access, note, lines, templates, pendingChunks, screenshots } = props;
  const router = useRouter();
  const toast = usePhoneToast();
  const isOwner = access.role === "owner";
  const canChange = access.canEdit;
  const summarizing = meeting.state === "summarizing";
  const generated = note.generated;
  const tasks = generated?.tasks ?? [];
  const [title, setTitle] = useState(meeting.title);
  const [tab, setTab] = useState<NoteTabId>("summary");
  const [sheet, setSheet] = useState<Sheet | null>(null);
  const [busy, setBusy] = useState(false);
  const [openPrint, setOpenPrint] = useState<MeetingScreenshot | null>(null);
  const [speakers, setSpeakers] = useState(props.speakers);
  const [naming, setNaming] = useState<string | null>(null);
  const [notesRenamed, setNotesRenamed] = useState(false);
  const [focusLine, setFocusLine] = useState<string | null>(null);
  const keepsGranolaNotes = meeting.source === "granola" && !meeting.templateId;
  const granolaWithoutTranscript = meeting.source === "granola" && lines.length === 0;
  const [templateId, setTemplateId] = useState(meeting.templateId ?? (keepsGranolaNotes ? "" : (templates[0]?.id ?? "")));
  const marks = useTaskMarks(meeting.id, props.taskDoneIds);
  const asking = useAskTurns(`/api/meetings/${meeting.id}/ask`);
  const recipes = useRecipes();
  const askView = useAskView();
  const retriedOnOpen = useRef(false);
  const failure = summaryFailureCopy({ summaryError: meeting.summaryError, source: meeting.source, pendingChunks });
  const canNameSpeakers = canChange && meeting.state !== "recording" && !summarizing;
  const choosesModel = canChange && templates.length > 0 && !granolaWithoutTranscript;
  const writesEmail = Boolean(generated) && !meeting.inTrash;
  const modelName = keepsGranolaNotes && templateId === "" ? "Granola" : (templates.find((template) => template.id === templateId)?.name ?? "");
  const mine = new Set(props.taskMineIds);
  const stopped = stoppedAlone(meeting.endedReason, props.inactivityMinutes);

  useEffect(() => {
    if (!summarizing) return;
    const timer = setInterval(() => router.refresh(), REFRESH_MS);
    return () => clearInterval(timer);
  }, [summarizing, router]);

  useEffect(() => {
    if (!props.retryPendingOnOpen || retriedOnOpen.current) return;
    retriedOnOpen.current = true;
    api(`/api/meetings/${meeting.id}/regenerate`, { body: {} })
      .then(() => router.refresh())
      .catch(() => {});
  }, [props.retryPendingOnOpen, meeting.id, router]);

  async function regenerate(nextTemplateId?: string) {
    setBusy(true);
    try {
      await api(`/api/meetings/${meeting.id}/regenerate`, { body: nextTemplateId ? { templateId: nextTemplateId } : {} });
      haptic("done");
      router.refresh();
    } catch (caught) {
      haptic("wrong");
      toast({ text: errorMessage(caught), action: { label: "Tentar de novo", run: () => void regenerate(nextTemplateId) } });
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string, done: string, failed: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic("tap");
      toast({ text: done });
    } catch {
      haptic("wrong");
      toast({ text: failed });
    }
  }

  function speakerSaved(change: SpeakerChange) {
    setSpeakers(change.speakers);
    setNaming(null);
    if (change.notesChanged) setNotesRenamed(true);
    router.refresh();
  }

  const copyItem: NoteMenuItem | null =
    tab === "notes"
      ? note.myNotes.trim()
        ? { id: "copiar", icon: "copy", label: "Copiar notas", run: () => void copy(note.myNotes, "Notas copiadas", "Não consegui copiar as notas.") }
        : null
      : tab === "transcript"
        ? access.canReadTranscript && lines.length > 0
          ? { id: "copiar", icon: "copy", label: "Copiar transcrição", run: () => void copy(transcriptToPlainText(title, lines), "Transcrição copiada", "Não consegui copiar a transcrição.") }
          : null
        : generated
          ? { id: "copiar", icon: "copy", label: "Copiar resumo", run: () => void copy(notesToPlainText(title, generated), "Resumo copiado", "Não consegui copiar o resumo.") }
          : null;

  const before: NoteMenuItem[] = [
    ...(copyItem ? [copyItem] : []),
    ...(writesEmail ? [{ id: "opcao-email", icon: "envelope-simple" as const, label: "Escrever e-mail", opens: true, run: () => setSheet("email") }] : []),
    ...(choosesModel ? [{ id: "opcao-modelo", icon: "file-text" as const, label: "Modelo do resumo", opens: true, run: () => setSheet("template") }] : []),
  ];
  const after: NoteMenuItem[] = canChange ? [{ id: "opcao-titulo", icon: "pencil-simple", label: "Mudar o título", run: () => setSheet("title") }] : [];

  const retry = (dataEl: string, label: string, run: () => void): ReactNode => (
    <button type="button" className="ph-bt w" data-el={dataEl} disabled={busy || summarizing} onClick={run}>
      {label}
    </button>
  );

  const textOf = (text: string) => <NoteItemText text={text} meetingId={meeting.id} prints={generated?.prints} screenshots={screenshots} onOpen={setOpenPrint} />;

  function summaryPanel(notes: GeneratedNotes) {
    return (
      <>
        <NoteSummary
          summary={notes.summary}
          thermometer={notes.thermometer}
          sections={notes.sections.map((section) => ({ title: section.title, items: section.items.map((item) => ({ text: item.text, mine: isForViewer(item.text, props.viewerFirstName) })) }))}
          textOf={textOf}
        >
          <ScreenshotStrip meetingId={meeting.id} screenshots={screenshots} />
        </NoteSummary>
        {choosesModel || writesEmail ? (
          <div className="ph-group-box tail">
            {choosesModel ? (
              <button type="button" className="ph-op" aria-haspopup="dialog" data-el="modelo-notas" disabled={busy || summarizing} onClick={() => setSheet("template")}>
                <PhoneIcon name="file-text" />
                <span className="ph-grow">Modelo do resumo</span>
                <em>
                  <span className="ph-cut">{modelName}</span>
                  <PhoneIcon name="caret-right" size={16} />
                </em>
              </button>
            ) : null}
            {writesEmail ? (
              <button type="button" className="ph-op" aria-haspopup="dialog" data-el="rascunho-email" onClick={() => setSheet("email")}>
                <PhoneIcon name="envelope-simple" />
                <span className="ph-grow">E-mail de acompanhamento</span>
                <em>
                  <PhoneIcon name="caret-right" size={16} />
                </em>
              </button>
            ) : null}
          </div>
        ) : null}
      </>
    );
  }

  function transcriptPanel() {
    if (!access.canReadTranscript) {
      return (
        <NoteEmpty title="Sem transcrição" dataEl="sem-transcricao">
          {meeting.ownerName} compartilhou só as notas. A transcrição não veio junto.
        </NoteEmpty>
      );
    }
    const missingSound = !summarizing && pendingChunks > 0;
    const pending = missingSound ? (
      <NoteCard title="Parte do áudio ainda não virou texto" detail="O som está guardado, nada se perdeu." tone="bad" role="alert" dataEl="aviso-parte-sem-texto">
        {canChange ? retry("acao-aviso-parte-sem-texto", "Tentar de novo", () => void regenerate(templateId || undefined)) : null}
      </NoteCard>
    ) : null;
    if (lines.length === 0) {
      return (
        <>
          {pending}
          <NoteEmpty title={summarizing ? summaryNowCopy(meeting.summaryProgress).title : "Sem transcrição"} dataEl="transcricao-vazia">
            {summarizing ? TRANSCRIPT_ARRIVES_ALONE : granolaWithoutTranscript ? "O Granola não entregou a transcrição desta reunião." : "Esta reunião não tem falas guardadas."}
          </NoteEmpty>
        </>
      );
    }
    return (
      <NoteTranscript
        meetingId={meeting.id}
        lines={lines}
        people={props.participants}
        resumedAt={meeting.resumedAt}
        screenshots={screenshots}
        focusKey={focusLine}
        naming={canNameSpeakers ? { speakers, onPick: setNaming, onVoices: () => setSheet("voices") } : null}
      >
        {pending}
      </NoteTranscript>
    );
  }

  return (
    <NoteFrame
      meeting={meeting}
      title={title}
      when={props.when}
      isOwner={isOwner}
      canShare={access.canShare}
      canManagePeople={isOwner && canChange}
      sealed={false}
      sharedBy={sharedByLine(access.role, meeting.ownerName, meeting.folderName)}
      people={props.participants}
      personalFolders={props.personalFolders}
      share={props.share}
      openShare={props.openShare}
      menu={{ before, after }}
      bottom={
        askView.open ? null : (
          <>
            <div className="ph-veil" aria-hidden="true" />
            <div className="ph-ask closed">
              <button type="button" className="ph-glass" aria-haspopup="dialog" data-el="perguntar" onClick={askView.show}>
                Pergunte sobre a reunião
              </button>
            </div>
          </>
        )
      }
    >
      {stopped ? (
        <NoteCard title={stopped} detail="Se a reunião continua, comece outra gravação para o resto." tone="warn" dataEl="aviso-parou-sozinha">
          {isOwner && meeting.endedReason === "inactivity" ? (
            <Link href="/configuracoes/gravacao" className="ph-bt" data-el="acao-aviso-parou-sem-som">
              Mudar o tempo
            </Link>
          ) : null}
        </NoteCard>
      ) : null}
      {meeting.state === "recording" ? <NoteCard title="Esta reunião ainda está sendo gravada" detail="O resumo aparece aqui quando a gravação parar." tone="info" dataEl="aviso-ainda-gravando" /> : null}
      {summarizing ? <NoteCard {...summaryNowCopy(meeting.summaryProgress)} foot={SUMMARY_ARRIVES_ALONE} tone="info" trail={trailOf(meeting.summaryProgress)} dataEl="aviso-etapas-da-nota" /> : null}
      {meeting.state === "summary-failed" ? (
        <NoteCard title={failure.title} detail={failure.detail} tone="bad" role="alert" dataEl="erro-resumo">
          {canChange && failure.kind !== "no-speech" ? retry("acao-erro-resumo", "Tentar de novo", () => void regenerate(templateId || undefined)) : null}
        </NoteCard>
      ) : null}
      {notesRenamed && canChange ? (
        <NoteCard title="O nome novo já aparece na nota" detail="Se o resumo ainda citar o nome antigo, gere o resumo de novo." tone="good" dataEl="nota-com-nome-novo">
          {retry("acao-nota-com-nome-novo", "Gerar o resumo de novo", () => {
            setNotesRenamed(false);
            void regenerate(templateId || undefined);
          })}
        </NoteCard>
      ) : null}
      <NoteTabs tabs={[SUMMARY_TAB, TASKS_TAB, TRANSCRIPT_TAB, ...(isOwner ? [NOTES_TAB] : [])]} current={tab} onChange={setTab}>
        {tab === "summary" ? (
          generated ? (
            summaryPanel(generated)
          ) : summarizing ? (
            <NoteTextSkeleton />
          ) : meeting.state === "ready" ? (
            <NoteEmpty title="Sem resumo" dataEl="sem-resumo" />
          ) : null
        ) : null}
        {tab === "tasks" ? (
          <NoteTasks
            tasks={tasks.map((task) => ({ id: task.id, text: task.text, owner: task.owner, kind: task.kind, mine: mine.has(task.id) }))}
            done={marks.done}
            onMark={marks.mark}
            emptyText={generated ? "Ninguém pediu nem assumiu nada nesta reunião." : "As tarefas aparecem junto com o resumo."}
          />
        ) : null}
        {tab === "transcript" ? transcriptPanel() : null}
        {tab === "notes" ? <OwnNotes text={note.myNotes} /> : null}
      </NoteTabs>
      <ScreenshotViewer meetingId={meeting.id} screenshot={openPrint} onClose={() => setOpenPrint(null)} />
      {askView.open ? <AskScreen title={title || "Sem título"} reading="Lendo a reunião" asking={asking} recipes={recipes} onClose={askView.hide} /> : null}
      {sheet === "title" ? <TitleSheet meetingId={meeting.id} title={title} onSaved={setTitle} onClose={() => setSheet(null)} /> : null}
      {sheet === "template" ? (
        <TemplateSheet
          templates={templates}
          current={templateId}
          onChoose={(next) => {
            setTemplateId(next);
            setSheet(null);
            void regenerate(next);
          }}
          onClose={() => setSheet(null)}
        />
      ) : null}
      {sheet === "email" ? <FollowUpSheet meetingId={meeting.id} onClose={() => setSheet(null)} /> : null}
      {sheet === "voices" ? <VoicesSheet speakers={speakers} canName={canNameSpeakers} ownsMeeting={isOwner} onPick={setNaming} onClose={() => setSheet(null)} /> : null}
      {naming ? (
        <SpeakerDialog
          meetingId={meeting.id}
          speaker={naming}
          voices={speakers}
          onClose={() => setNaming(null)}
          onSaved={speakerSaved}
          onShowLine={(key) => {
            setNaming(null);
            setSheet(null);
            setFocusLine(key);
            setTab("transcript");
          }}
        />
      ) : null}
    </NoteFrame>
  );
}
