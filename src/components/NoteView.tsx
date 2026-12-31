"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { countLabel } from "@/lib/format";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { notesToPlainText } from "@/lib/notes/schema";
import type { MeetingScreenshot } from "@/lib/screenshot-placement";
import { summaryFailureCopy } from "@/lib/summary-failure";
import { AskBar } from "./AskBar";
import { Avatar } from "./Avatar";
import { FollowUpDraft } from "./FollowUpDraft";
import { FormattedNotes } from "./FormattedNotes";
import { FolderPicker } from "./FolderPicker";
import { BackIcon, NotesIcon, ShareIcon } from "./icons";
import { splitBold } from "./InlineText";
import { MeetingParticipants } from "./MeetingParticipants";
import type { ClientAccess, ClientFolder, ClientLine, ClientMeeting, ClientNote, ClientPersonalFolder, ClientSpeaker, ClientTemplateOption } from "./meeting-types";
import { Modal } from "./Modal";
import { NoteMoreMenu } from "./NoteMoreMenu";
import { NoteNotice, RecordingDot, withoutFinalPeriod } from "./NoteNotice";
import { NoteItemText, ScreenshotStrip, ScreenshotViewer } from "./Screenshots";
import { ShareDialog } from "./ShareDialog";
import { SkeletonLines } from "./Skeleton";
import { SpeakerDialog, type SpeakerChange } from "./SpeakerDialog";
import { TaskList } from "./TaskList";
import { ThermometerBlock } from "./ThermometerBlock";
import { TitleField } from "./TitleField";
import { TranscriptPanel, TranscriptPill, type TranscriptPanelView } from "./TranscriptPanel";
import { SummaryProgressNotice, TRANSCRIPT_ARRIVES_ALONE } from "./SummaryProgress";
import { summaryNowCopy } from "@/lib/summary-progress";

type Props = {
  meeting: ClientMeeting;
  access: ClientAccess;
  note: ClientNote;
  lines: ClientLine[];
  screenshots: MeetingScreenshot[];
  speakers: ClientSpeaker[];
  templates: ClientTemplateOption[];
  folders: ClientFolder[];
  personalFolders: ClientPersonalFolder[];
  pendingChunks: number;
  retryPendingOnOpen: boolean;
  openShare?: boolean;
  whenLabel: string;
  participants: NoteParticipant[];
  inactivityMinutes: number | null;
  audience: { name: string; initials: string; avatarUrl: string | null }[];
  audienceExtra: number;
  viewerFirstName: string;
  taskDoneIds: string[];
  taskMineIds: string[];
};

type NoteContent = "summary" | "notes" | "transcript";

const SWIPE_MIN_PX = 60;

type ActionError = { message: string; retry: (() => void) | null };

function normalize(text: string): string {
  return text
    .toLowerCase()
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .trim();
}

function isAddressedToViewer(itemText: string, viewerFirstName: string): boolean {
  const first = splitBold(itemText)[0];
  if (!first || !first.bold) return false;
  return normalize(first.text) === normalize(viewerFirstName);
}

function stoppedBySilenceTitle(minutes: number | null): string {
  if (!minutes || minutes <= 0) return "A gravação parou sozinha depois de um tempo sem som";
  return `A gravação parou sozinha depois de ${countLabel(minutes, "minuto", "minutos")} sem som`;
}

export function noteCrumbRoot(meeting: Pick<ClientMeeting, "visibility" | "folderId" | "folderName">, isOwner: boolean, inTeam = false): { label: string; href: string } {
  if ((isOwner || inTeam) && meeting.visibility === "folder" && meeting.folderId) return { label: meeting.folderName ?? "Time", href: `/times/${meeting.folderId}` };
  if (!isOwner) return { label: "Compartilhadas comigo", href: "/?v=compartilhadas" };
  return { label: "Minhas notas", href: "/?v=minhas" };
}

export function NoteView(props: Props) {
  const { meeting, access, note, lines, templates, folders, pendingChunks } = props;
  const router = useRouter();
  const isOwner = access.role === "owner";
  const canChange = access.canEdit;
  const canShare = access.canShare && !meeting.inTrash;
  const ownNotes = isOwner ? note.myNotes.trim() : "";
  const [content, setContent] = useState<NoteContent>("summary");
  const [panel, setPanel] = useState<TranscriptPanelView | null>(null);
  const [focusLine, setFocusLine] = useState<string | null>(null);
  const [openPrint, setOpenPrint] = useState<MeetingScreenshot | null>(null);
  const [sharing, setSharing] = useState(Boolean(props.openShare) && canShare);
  const [confirmingDelete, setConfirmingDelete] = useState(false);
  const [folderChoices, setFolderChoices] = useState(props.personalFolders);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<ActionError | null>(null);
  const keepsGranolaNotes = meeting.source === "granola" && !meeting.templateId;
  const granolaWithoutTranscript = meeting.source === "granola" && lines.length === 0;
  const [templateId, setTemplateId] = useState(meeting.templateId ?? (keepsGranolaNotes ? "" : (templates[0]?.id ?? "")));
  const generated = note.generated;
  const failure = summaryFailureCopy({ summaryError: meeting.summaryError, source: meeting.source, pendingChunks });
  const retriedOnOpen = useRef(false);
  const [speakers, setSpeakers] = useState(props.speakers);
  const [naming, setNaming] = useState<string | null>(null);
  const [notesRenamed, setNotesRenamed] = useState(false);
  const canNameSpeakers = canChange && meeting.state !== "recording" && meeting.state !== "summarizing";
  const unnamedSpeakers = speakers.filter((speaker) => speaker.anonymous && !speaker.confirmed).length;
  const showsContentSwitch = isOwner;
  const showingNotes = content === "notes" && showsContentSwitch;
  const showingTranscript = content === "transcript";
  const swipeRef = useRef<{ x: number; y: number } | null>(null);
  const summarizing = meeting.state === "summarizing";

  function speakerSaved(change: SpeakerChange) {
    setSpeakers(change.speakers);
    setNaming(null);
    if (change.notesChanged) setNotesRenamed(true);
    router.refresh();
  }

  useEffect(() => {
    if (!props.openShare) return;
    const url = new URL(window.location.href);
    url.searchParams.delete("compartilhar");
    window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
  }, [props.openShare]);

  useEffect(() => {
    if (meeting.state !== "summarizing") return;
    const timer = setInterval(() => router.refresh(), 3000);
    return () => clearInterval(timer);
  }, [meeting.state, router]);

  useEffect(() => {
    if (!panel || naming || confirmingDelete || sharing) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setPanel(null);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [panel, naming, confirmingDelete, sharing]);

  async function regenerate(nextTemplateId?: string) {
    setBusy(true);
    setError(null);
    try {
      await api(`/api/meetings/${meeting.id}/regenerate`, { body: nextTemplateId ? { templateId: nextTemplateId } : {} });
      router.refresh();
    } catch (caught) {
      setError({ message: errorMessage(caught), retry: () => void regenerate(nextTemplateId) });
    } finally {
      setBusy(false);
    }
  }

  useEffect(() => {
    if (!props.retryPendingOnOpen || retriedOnOpen.current) return;
    retriedOnOpen.current = true;
    api(`/api/meetings/${meeting.id}/regenerate`, { body: {} })
      .then(() => router.refresh())
      .catch(() => {});
  }, [props.retryPendingOnOpen, meeting.id, router]);

  const copyLabel = showingNotes ? "Copiar notas" : "Copiar resumo";
  const canCopy = showingNotes ? ownNotes !== "" : Boolean(generated);

  async function copyContent(): Promise<boolean> {
    const text = showingNotes ? note.myNotes : generated ? notesToPlainText(meeting.title, generated) : "";
    try {
      await navigator.clipboard.writeText(text);
      return true;
    } catch {
      setError({ message: showingNotes ? "Não consegui copiar as notas. Selecione o texto e copie à mão" : "Não consegui copiar o resumo. Selecione o texto e copie à mão", retry: () => void copyContent() });
      return false;
    }
  }

  async function moveToTrash() {
    setBusy(true);
    try {
      await api(`/api/meetings/${meeting.id}`, { method: "DELETE" });
      router.push("/");
      router.refresh();
    } catch (caught) {
      setError({ message: errorMessage(caught), retry: () => setConfirmingDelete(true) });
      setBusy(false);
      setConfirmingDelete(false);
    }
  }

  async function restore() {
    setBusy(true);
    try {
      await api(`/api/meetings/${meeting.id}/restore`, { body: {} });
      router.refresh();
    } catch (caught) {
      setError({ message: errorMessage(caught), retry: () => void restore() });
    } finally {
      setBusy(false);
    }
  }

  function chooseContent(next: NoteContent) {
    if (content === "transcript" && next !== "transcript") setPanel(null);
    setContent(next);
  }

  function swipeTabs(endX: number, endY: number) {
    const start = swipeRef.current;
    swipeRef.current = null;
    if (!start || !window.matchMedia("(max-width: 860px)").matches) return;
    const dx = endX - start.x;
    if (Math.abs(dx) < SWIPE_MIN_PX || Math.abs(dx) < Math.abs(endY - start.y) * 1.5) return;
    const order: NoteContent[] = showsContentSwitch ? ["summary", "notes", "transcript"] : ["summary", "transcript"];
    const current = order.indexOf(showingNotes ? "notes" : showingTranscript ? "transcript" : "summary");
    const next = order[current + (dx < 0 ? 1 : -1)];
    if (next) chooseContent(next);
  }

  function togglePanel() {
    setPanel((current) => (current ? null : "transcript"));
  }

  const crumbRoot = noteCrumbRoot(meeting, isOwner, access.role === "folder");

  const sharedBy =
    access.role === "folder"
      ? `${meeting.ownerName} compartilhou com o time ${meeting.folderName ?? ""}`.trim()
      : access.role === "people"
        ? `${meeting.ownerName} compartilhou com você`
        : access.role === "link"
          ? `${meeting.ownerName} compartilhou por link`
          : null;

  const showsModel = canChange && templates.length > 0 && !granolaWithoutTranscript && !showingNotes && content !== "transcript";
  const retryButton = (dataEl: string, onClick: () => void, label = "Tentar de novo") => (
    <button type="button" className="btn" data-el={dataEl} disabled={busy || summarizing} onClick={onClick}>
      {label}
    </button>
  );

  return (
    <main className="main">
      <div className="top note-top">
        <Link href={crumbRoot.href} className="m-ib only-mobile" data-el="voltar" aria-label={`Voltar para ${crumbRoot.label}`}>
          <BackIcon />
        </Link>
        <span className="crumb" data-el="caminho">
          <Link href={crumbRoot.href}>{crumbRoot.label}</Link> / <b>{meeting.title || "Sem título"}</b>
        </span>
        <span className="sp" />
        <div className="avs hide-mobile" data-el="quem-ve" aria-label="Quem vê esta reunião">
          {props.audience.map((person, index) => (
            <Avatar key={`${person.name}-${index}`} initials={person.initials} avatarUrl={person.avatarUrl} className={index === 0 ? "av g" : "av"} title={person.name} />
          ))}
          {props.audienceExtra > 0 ? <span className="av">+{props.audienceExtra}</span> : null}
        </div>
        {canShare ? (
          <>
            <button type="button" className="btn primary hide-mobile" data-el="compartilhar" onClick={() => setSharing(true)}>
              Compartilhar
            </button>
            <button type="button" className="m-ib only-mobile" data-el="compartilhar-celular" aria-label="Compartilhar" onClick={() => setSharing(true)}>
              <ShareIcon />
            </button>
          </>
        ) : null}
        <NoteMoreMenu
          copyLabel={copyLabel}
          canCopy={canCopy}
          onCopy={copyContent}
          canDelete={isOwner && canChange && !meeting.inTrash}
          deleteBlockedReason={meeting.state === "recording" ? "Pare a gravação antes de excluir" : null}
          onDelete={() => setConfirmingDelete(true)}
        />
      </div>
      <div className="body">
        <div className="col note">
          {meeting.inTrash ? (
            <div className="note-notice-top">
              <NoteNotice
                tone="warn"
                dataEl="aviso-lixeira"
                title="Esta reunião está na lixeira"
                detail="Só você vê, e nada foi apagado"
                action={isOwner ? retryButton("acao-aviso-lixeira", () => void restore(), "Restaurar") : null}
              />
            </div>
          ) : null}
          {sharedBy ? (
            <p className="muted small" data-el="quem-compartilhou" style={{ marginBottom: 6 }}>
              {sharedBy}
            </p>
          ) : null}
          <TitleField meetingId={meeting.id} initialTitle={meeting.title} editable={canChange} />
          <div className="note-meta" data-el="meta">
            <span className="note-when" data-el="quando">
              {props.whenLabel}
            </span>
            <MeetingParticipants people={props.participants} meetingId={meeting.id} canManage={isOwner && canChange} />
            {meeting.inTrash ? null : <FolderPicker meetingId={meeting.id} choices={folderChoices} onChoicesChange={setFolderChoices} />}
          </div>

          <div className={showsContentSwitch || showsModel ? "note-ctl" : "note-ctl no-controls"} data-el="abas">
            <div className={showsContentSwitch ? "segmented" : "segmented only-mobile-flex"} role="tablist" aria-label="O que a nota mostra" data-el="notas-ou-resumo">
              {showsContentSwitch ? (
                <button type="button" role="tab" id="ver-notas" aria-selected={showingNotes} aria-controls="conteudo-da-nota" className={showingNotes ? "on tab-notes" : "tab-notes"} data-el="ver-notas" onClick={() => chooseContent("notes")}>
                  Notas
                </button>
              ) : null}
              <button
                type="button"
                role="tab"
                id="ver-resumo"
                aria-selected={!showingNotes && !showingTranscript}
                aria-controls="conteudo-da-nota"
                className={showingNotes || showingTranscript ? "tab-summary" : "on tab-summary"}
                data-el="ver-resumo"
                onClick={() => chooseContent("summary")}
              >
                Resumo
              </button>
              <button
                type="button"
                role="tab"
                id="ver-transcricao"
                aria-selected={showingTranscript}
                aria-controls="conteudo-da-nota"
                className={showingTranscript ? "on only-mobile tab-transcript" : "only-mobile tab-transcript"}
                data-el="ver-transcricao"
                onClick={() => {
                  setPanel(null);
                  setContent("transcript");
                }}
              >
                Transcrição
              </button>
            </div>
            {showsModel ? (
              <label className="select-with-icon model-select">
                <NotesIcon size={14} />
                <span className="sr-only">Modelo do resumo</span>
                <select
                  className="btn sm"
                  data-el="modelo-notas"
                  value={templateId}
                  disabled={busy || summarizing}
                  onChange={(event) => {
                    setTemplateId(event.target.value);
                    void regenerate(event.target.value);
                  }}
                >
                  {keepsGranolaNotes && templateId === "" ? (
                    <option value="" disabled>
                      Modelo: Granola
                    </option>
                  ) : null}
                  {templates.map((template) => (
                    <option key={template.id} value={template.id}>
                      Modelo: {template.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>

          <div
            id="conteudo-da-nota"
            role="tabpanel"
            aria-labelledby={showingNotes ? "ver-notas" : showingTranscript ? "ver-transcricao" : "ver-resumo"}
            onTouchStart={(event) => {
              const touch = event.touches[0];
              swipeRef.current = touch && event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY } : null;
            }}
            onTouchEnd={(event) => {
              const touch = event.changedTouches[0];
              if (touch) swipeTabs(touch.clientX, touch.clientY);
            }}
          >
            <div className="note-notices">
              {error ? (
                <NoteNotice
                  tone="error"
                  role="alert"
                  dataEl="erro-acao"
                  title={withoutFinalPeriod(error.message)}
                  action={
                    error.retry
                      ? retryButton("acao-erro-acao", () => {
                          const retry = error.retry;
                          setError(null);
                          retry?.();
                        })
                      : null
                  }
                />
              ) : null}
              {meeting.endedReason === "too-long" ? (
                <NoteNotice tone="warn" dataEl="aviso-parou-limite" title="A gravação parou sozinha em 3 horas, o limite do ZumZum" detail="Se a reunião continua, comece outra gravação para o resto" />
              ) : null}
              {meeting.endedReason === "inactivity" ? (
                <NoteNotice
                  tone="warn"
                  dataEl="aviso-parou-sem-som"
                  title={stoppedBySilenceTitle(props.inactivityMinutes)}
                  detail="Se a reunião continua, comece outra gravação para o resto"
                  action={
                    isOwner ? (
                      <Link href="/configuracoes/gravacao" className="btn" data-el="acao-aviso-parou-sem-som">
                        Mudar o tempo
                      </Link>
                    ) : null
                  }
                />
              ) : null}
              {meeting.state === "recording" ? (
                <NoteNotice tone="info" role="status" dataEl="aviso-ainda-gravando" icon={<RecordingDot />} title="Esta reunião ainda está sendo gravada" detail="O resumo aparece aqui quando a gravação parar" />
              ) : null}
              {summarizing ? <SummaryProgressNotice progress={meeting.summaryProgress} /> : null}
              {meeting.state === "summary-failed" ? (
                <NoteNotice
                  tone="error"
                  role="alert"
                  dataEl="erro-resumo"
                  kind={failure.kind}
                  title={failure.title}
                  detail={failure.detail}
                  action={canChange && failure.kind !== "no-speech" ? retryButton("acao-erro-resumo", () => void regenerate(templateId || undefined)) : null}
                />
              ) : null}
              {notesRenamed && canChange ? (
                <NoteNotice
                  tone="ok"
                  role="status"
                  dataEl="nota-com-nome-novo"
                  title="O nome novo já aparece na nota"
                  detail="Se o resumo ainda citar o nome antigo, gere o resumo de novo"
                  action={retryButton(
                    "acao-nota-com-nome-novo",
                    () => {
                      setNotesRenamed(false);
                      void regenerate(templateId || undefined);
                    },
                    "Gerar o resumo de novo",
                  )}
                />
              ) : null}
              {canNameSpeakers && access.canReadTranscript && unnamedSpeakers > 0 ? (
                <NoteNotice
                  tone="warn"
                  dataEl="vozes-sem-nome"
                  title={unnamedSpeakers === 1 ? "1 voz ficou sem nome" : `${unnamedSpeakers} vozes ficaram sem nome`}
                  detail="Diga quem é cada uma para a nota mostrar o nome certo"
                  action={
                    <button type="button" className="btn" data-el="acao-vozes-sem-nome" onClick={() => setPanel("voices")}>
                      Dar nome às vozes
                    </button>
                  }
                />
              ) : null}
            </div>

            {showingTranscript ? (
              <TranscriptPanel
                inline
                view={panel ?? "transcript"}
                onViewChange={setPanel}
                onClose={() => setContent("summary")}
                meetingId={meeting.id}
                meetingTitle={meeting.title}
                ownerName={meeting.ownerName}
                lines={lines}
                screenshots={props.screenshots}
                resumedAt={meeting.resumedAt}
                speakers={speakers}
                faces={props.participants.filter((person) => person.spoke)}
                canReadTranscript={access.canReadTranscript}
                canNameSpeakers={canNameSpeakers}
                ownsMeeting={isOwner}
                emptyTitle={summarizing ? summaryNowCopy(meeting.summaryProgress).title : "Sem transcrição"}
                emptyText={summarizing ? TRANSCRIPT_ARRIVES_ALONE : granolaWithoutTranscript ? "O Granola não entregou a transcrição desta reunião." : "Esta reunião não tem falas guardadas."}
                pendingChunks={summarizing ? 0 : pendingChunks}
                retrying={busy || summarizing}
                onRetry={canChange ? () => void regenerate(templateId || undefined) : null}
                onPickSpeaker={setNaming}
                focusKey={focusLine}
              />
            ) : showingNotes ? (
              ownNotes !== "" ? (
                <div className="own-notes" data-el="suas-notas">
                  <FormattedNotes text={note.myNotes} />
                </div>
              ) : (
                <div className="own-notes-empty" data-el="notas-vazias">
                  <p className="own-notes-empty-title">Você não escreveu notas nesta reunião</p>
                  <p className="own-notes-empty-hint">O que você escrever enquanto grava aparece aqui.</p>
                </div>
              )
            ) : (
              <>
                {summarizing ? <SkeletonLines rows={4} /> : null}
                {generated ? (
                  <div className="summary" data-el="nota-gerada">
                    {generated.summary ? (
                      <p className="summary-lede" data-el="uma-linha">
                        {generated.summary}
                      </p>
                    ) : null}
                    {generated.thermometer ? <ThermometerBlock thermometer={generated.thermometer} /> : null}
                    {generated.sections
                      .filter((section) => section.items.length > 0)
                      .map((section) => (
                        <section key={section.title}>
                          <h3>{section.title}</h3>
                          <ul>
                            {section.items.map((item, index) => {
                              const forViewer = isAddressedToViewer(item.text, props.viewerFirstName);
                              return (
                                <li key={index} className={forViewer ? "you" : undefined}>
                                  <NoteItemText text={item.text} meetingId={meeting.id} prints={generated.prints} screenshots={props.screenshots} onOpen={setOpenPrint} />
                                  {forViewer ? <span className="muted small"> (você)</span> : null}
                                </li>
                              );
                            })}
                          </ul>
                        </section>
                      ))}
                    <ScreenshotStrip meetingId={meeting.id} screenshots={props.screenshots} />
                    <TaskList meetingId={meeting.id} tasks={generated.tasks ?? []} doneIds={props.taskDoneIds} mineIds={props.taskMineIds} />
                    {!meeting.inTrash ? (
                      <div className="row" style={{ marginTop: 18 }}>
                        <FollowUpDraft meetingId={meeting.id} />
                      </div>
                    ) : null}
                  </div>
                ) : null}
              </>
            )}
          </div>
        </div>
      </div>
      <ScreenshotViewer meetingId={meeting.id} screenshot={openPrint} onClose={() => setOpenPrint(null)} />
      {panel && !showingTranscript ? (
        <TranscriptPanel
          view={panel}
          onViewChange={setPanel}
          onClose={() => setPanel(null)}
          meetingId={meeting.id}
          meetingTitle={meeting.title}
          ownerName={meeting.ownerName}
          lines={lines}
          screenshots={props.screenshots}
          resumedAt={meeting.resumedAt}
          speakers={speakers}
          faces={props.participants.filter((person) => person.spoke)}
          canReadTranscript={access.canReadTranscript}
          canNameSpeakers={canNameSpeakers}
          ownsMeeting={isOwner}
          emptyTitle={summarizing ? summaryNowCopy(meeting.summaryProgress).title : "Sem transcrição"}
          emptyText={summarizing ? TRANSCRIPT_ARRIVES_ALONE : granolaWithoutTranscript ? "O Granola não entregou a transcrição desta reunião." : "Esta reunião não tem falas guardadas."}
          pendingChunks={summarizing ? 0 : pendingChunks}
          retrying={busy || summarizing}
          onRetry={canChange ? () => void regenerate(templateId || undefined) : null}
          onPickSpeaker={setNaming}
          focusKey={focusLine}
        />
      ) : null}
      <AskBar
        endpoint={`/api/meetings/${meeting.id}/ask`}
        placeholder="Pergunte sobre esta reunião"
        answerTitle="Pergunta sobre esta reunião"
        beside={<TranscriptPill open={panel !== null} onToggle={togglePanel} />}
        hidePanels={panel !== null}
        onAsk={() => setPanel(null)}
      />
      {confirmingDelete ? (
        <Modal
          title="Excluir esta reunião?"
          description={`"${meeting.title}" sai da sua lista e da de quem tinha acesso. Ela fica na lixeira, de onde você pode restaurar.`}
          dataEl="dialogo-excluir-reuniao"
          onClose={() => setConfirmingDelete(false)}
          width={440}
        >
          <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
            <button type="button" className="btn ghost" data-el="cancelar-exclusao" onClick={() => setConfirmingDelete(false)}>
              Cancelar
            </button>
            <button type="button" className="btn del" data-el="confirmar-exclusao" disabled={busy} onClick={() => void moveToTrash()}>
              {busy ? "Excluindo" : "Excluir reunião"}
            </button>
          </div>
        </Modal>
      ) : null}
      {naming ? (
        <SpeakerDialog
          meetingId={meeting.id}
          speaker={naming}
          voices={speakers}
          onClose={() => setNaming(null)}
          onSaved={speakerSaved}
          onShowLine={(key) => {
            setNaming(null);
            setFocusLine(key);
            setPanel("transcript");
          }}
        />
      ) : null}
      {sharing ? <ShareDialog meeting={meeting} folders={folders} addOnly={!isOwner} onClose={() => setSharing(false)} /> : null}
    </main>
  );
}
