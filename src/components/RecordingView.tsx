"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { askDesktopApp, DESKTOP_LINKS } from "@/lib/desktop-links";
import { clockTime, countLabel, elapsedClock } from "@/lib/format";
import { HEARING_MESSAGES } from "@/lib/recording-hearing";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { Avatar } from "./Avatar";
import { FolderPicker } from "./FolderPicker";
import { CheckIcon, ChevronDownIcon, ChevronRightIcon, CloseIcon, LaptopIcon, LockIcon, MicIcon, NotesIcon, PauseIcon, PeopleIcon, PlayIcon, SoundIcon, StopSquare } from "./icons";
import { MeetingParticipants } from "./MeetingParticipants";
import type { ClientFolder, ClientLine, ClientMeeting, ClientPersonalFolder, ClientTemplateOption } from "./meeting-types";
import { CopyMenuItem, DeleteMenuItem, MoreMenu } from "./NoteMoreMenu";
import { NoteNotice, RecordingDot, withoutFinalPeriod } from "./NoteNotice";
import { noteCrumbRoot } from "./NoteView";
import { GROW_FROM_RECORD_BUTTON, LOCKED_SCREEN_SETTINGS, useRecorder } from "./RecorderProvider";
import { ShareDialog } from "./ShareDialog";
import { captureTabAudio, TabAudioDialog } from "./TabAudioDialog";
import { TitleField } from "./TitleField";
import { TranscriptLines } from "./TranscriptLines";

type Props = {
  meeting: ClientMeeting;
  initialNotes: string;
  initialLines: ClientLine[];
  folders: ClientFolder[];
  personalFolders: ClientPersonalFolder[];
  participants: NoteParticipant[];
  whenLabel: string;
  serverNow: string;
  templates: ClientTemplateOption[];
  audience: { name: string; initials: string; avatarUrl: string | null }[];
  audienceExtra: number;
};

type NoteContent = "notes" | "summary" | "live";

type LivePayload = {
  state: ClientMeeting["state"];
  now: string;
  captionsOffAt: string | null;
  liveTranscript?: boolean;
  pendingChunks: number;
  lines: ClientLine[];
};

const POLL_MILLISECONDS = 2000;
const AUTOSAVE_MILLISECONDS = 800;
const CAPTIONS_STALE_SECONDS = 40;
const LIVE_LINE_MILLISECONDS = 6000;
const LIVE_PANEL_ID = "live-transcript-panel";
const METER_BARS = 6;
const WAVE_HEIGHTS = [10, 18, 26, 14, 8, 22, 34, 20, 12, 16, 28, 40, 24, 14, 30, 18, 10, 20, 36, 22, 12, 26, 18, 30, 44, 26, 16, 34, 48, 30, 20, 40];

function useGrowIn(): boolean {
  const [grows] = useState(() => {
    if (typeof window === "undefined") return false;
    try {
      const flagged = sessionStorage.getItem(GROW_FROM_RECORD_BUTTON) === "1";
      sessionStorage.removeItem(GROW_FROM_RECORD_BUTTON);
      return flagged;
    } catch {
      return false;
    }
  });
  return grows;
}

function noticeParts(message: string): { title: string; detail: string | null } {
  const end = message.indexOf(". ");
  if (end < 0) return { title: withoutFinalPeriod(message), detail: null };
  return { title: message.slice(0, end), detail: withoutFinalPeriod(message.slice(end + 2)) };
}

function durationWords(seconds: number): string {
  if (seconds < 60) return countLabel(seconds, "segundo", "segundos");
  return countLabel(Math.floor(seconds / 60), "minuto", "minutos");
}

function sourceNoticeOf(meeting: ClientMeeting): string {
  if (meeting.source === "audio") return "O som vira texto e é apagado. Só o texto fica guardado.";
  if (meeting.source === "captions") return "O texto vem das legendas do Meet. Nenhum áudio sai do seu computador.";
  return "O app transcreve neste computador. Nenhum áudio sai dele.";
}

export function RecordingView({ meeting, initialNotes, initialLines, folders, serverNow, templates, ...props }: Props) {
  const router = useRouter();
  const recorder = useRecorder();
  const [notes, setNotes] = useState(initialNotes);
  const [saveFailed, setSaveFailed] = useState(false);
  const [lines, setLines] = useState<ClientLine[]>(initialLines);
  const [clockOffset] = useState(() => new Date(serverNow).getTime() - Date.now());
  const [nowMillis, setNowMillis] = useState(() => new Date(serverNow).getTime());
  const [captionsOffAt, setCaptionsOffAt] = useState<string | null>(meeting.captionsOffAt);
  const [liveTranscript, setLiveTranscript] = useState(true);
  const [onEndFolderId, setOnEndFolderId] = useState(meeting.onEndFolderId ?? "");
  const [folderChoices, setFolderChoices] = useState(props.personalFolders);
  const [panelOpen, setPanelOpen] = useState(false);
  const [content, setContent] = useState<NoteContent>("notes");
  const [templateId, setTemplateId] = useState(meeting.templateId ?? templates[0]?.id ?? "");
  const [sharing, setSharing] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const sinceRef = useRef<string | null>(initialLines.reduce<string | null>((latest, line) => (!latest || line.updatedAt > latest ? line.updatedAt : latest), null));
  const savedNotesRef = useRef(initialNotes);
  const notesRef = useRef<HTMLTextAreaElement>(null);
  const isAudio = meeting.source === "audio";
  const fromMeetCaptions = meeting.source === "captions";
  const stopsInDesktopApp = recorder.desktop && meeting.source === "app";
  const recordingHere = recorder.activeMeetingId === meeting.id;
  const microphoneProblem = recordingHere && recorder.microphoneProblem?.meetingId === meeting.id ? recorder.microphoneProblem : null;
  const choosingTab = recordingHere && recorder.tabDialogFor === meeting.id;
  const waitingForSource = isAudio && recordingHere && recorder.activeSources.length === 0;
  const showingNotes = content === "notes";
  const showingLive = content === "live";
  const growsIn = useGrowIn();
  const stoppedAt = recordingHere && !stopping ? (microphoneProblem?.cutAt ?? null) : null;

  useEffect(() => {
    const timer = setInterval(() => setNowMillis(Date.now() + clockOffset), 1000);
    return () => clearInterval(timer);
  }, [clockOffset]);

  useEffect(() => {
    let cancelled = false;
    const poll = async () => {
      try {
        const query = sinceRef.current ? `?since=${encodeURIComponent(sinceRef.current)}` : "";
        const payload = await api<LivePayload>(`/api/meetings/${meeting.id}/live${query}`);
        if (cancelled) return;
        setCaptionsOffAt(payload.captionsOffAt);
        setLiveTranscript(payload.liveTranscript !== false);
        if (payload.lines.length > 0) {
          setLines((current) => {
            const byKey = new Map(current.map((line) => [line.key, line]));
            for (const line of payload.lines) byKey.set(line.key, line);
            return [...byKey.values()].sort((left, right) => left.at.localeCompare(right.at));
          });
          for (const line of payload.lines) {
            if (!sinceRef.current || line.updatedAt > sinceRef.current) sinceRef.current = line.updatedAt;
          }
        }
        if (payload.state !== "recording") router.refresh();
      } catch {}
    };
    const timer = setInterval(() => void poll(), POLL_MILLISECONDS);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [meeting.id, router]);

  useEffect(() => {
    if (notes === savedNotesRef.current) return;
    const timer = setTimeout(async () => {
      try {
        await api(`/api/meetings/${meeting.id}/notes`, { method: "PUT", body: { myNotes: notes } });
        savedNotesRef.current = notes;
        setSaveFailed(false);
      } catch {
        setSaveFailed(true);
      }
    }, AUTOSAVE_MILLISECONDS);
    return () => clearTimeout(timer);
  }, [notes, meeting.id]);

  useLayoutEffect(() => {
    const editor = notesRef.current;
    if (!editor) return;
    editor.style.height = "auto";
    editor.style.height = `${editor.scrollHeight}px`;
  }, [notes, showingNotes]);

  useEffect(() => {
    if (!panelOpen || choosingTab) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== "Escape") return;
      event.preventDefault();
      setPanelOpen(false);
    };
    document.addEventListener("keydown", onKeyDown);
    return () => document.removeEventListener("keydown", onKeyDown);
  }, [panelOpen, choosingTab]);

  const elapsedSeconds = Math.max(0, Math.floor((nowMillis - new Date(meeting.startedAt).getTime()) / 1000));
  const captionsOffSeconds = captionsOffAt ? Math.floor((nowMillis - new Date(captionsOffAt).getTime()) / 1000) : 0;
  const lastLine = lines[lines.length - 1];
  const liveKey = lastLine && lastLine.source !== "chat" && nowMillis - new Date(lastLine.updatedAt).getTime() < LIVE_LINE_MILLISECONDS ? lastLine.key : null;
  const meterMoves = isAudio ? recordingHere && recorder.hearing && !recorder.paused && !stopping : !stopping && liveKey !== null;
  const canPause = isAudio && (recordingHere || stopping);
  const canAddTab = isAudio && recordingHere && !stopping && recorder.recordingKind === "mic-and-tab" && recorder.activeSources.includes("mic") && !recorder.activeSources.includes("tab");

  async function changeOnEnd(value: string) {
    setOnEndFolderId(value);
    try {
      await api(`/api/meetings/${meeting.id}`, { method: "PATCH", body: { onEndFolderId: value || null } });
    } catch (caught) {
      setError(errorMessage(caught));
    }
  }

  async function changeTemplate(value: string) {
    const previous = templateId;
    setTemplateId(value);
    try {
      await api(`/api/meetings/${meeting.id}`, { method: "PATCH", body: { templateId: value } });
    } catch (caught) {
      setTemplateId(previous);
      setError(errorMessage(caught));
    }
  }

  async function copyConsent(): Promise<boolean> {
    try {
      await navigator.clipboard.writeText(recorder.consentMessage);
      return true;
    } catch {
      setError("Não consegui copiar o aviso");
      return false;
    }
  }

  async function recordTabOnly() {
    setError(null);
    const captured = await captureTabAudio();
    if (!captured) return;
    if ("problem" in captured) {
      setError(captured.problem);
      return;
    }
    recorder.addSource(meeting.id, "tab", captured.stream);
  }

  async function stop() {
    setStopping(true);
    setError(null);
    try {
      if (notes !== savedNotesRef.current) {
        await api(`/api/meetings/${meeting.id}/notes`, { method: "PUT", body: { myNotes: notes } });
        savedNotesRef.current = notes;
      }
      if (stopsInDesktopApp) {
        askDesktopApp(DESKTOP_LINKS.stop);
        return;
      }
      if (recordingHere) await recorder.stopAndFlush();
      await api(`/api/meetings/${meeting.id}/stop`, { body: {} });
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setStopping(false);
    }
  }

  const microphoneNotice = microphoneProblem ? noticeParts(microphoneProblem.message) : null;
  const tabProblem = recordingHere && !stopping && recorder.tabProblem?.meetingId === meeting.id ? recorder.tabProblem : null;
  const tabNotice = tabProblem ? noticeParts(tabProblem.message) : null;
  const hearingProblem = recordingHere && !stopping && !microphoneProblem && recorder.hearingNotice?.meetingId === meeting.id ? recorder.hearingNotice.problem : null;
  const onEndFolder = folders.find((folder) => folder.id === onEndFolderId) ?? null;
  const timeLabel = `${stopping ? "Gravou" : "Gravando há"} ${durationWords(elapsedSeconds)}. ${panelOpen ? "Fechar" : "Abrir"} a transcrição`;
  const crumbRoot = noteCrumbRoot(meeting, true);

  return (
    <main className={growsIn ? "main recording-main grow-in" : "main recording-main"}>
      <div className="top recording-top">
        <Link href="/" className="m-ib only-mobile" data-el="minimizar" aria-label="Encolher a gravação">
          <ChevronDownIcon />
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
        <label className="sr-only" htmlFor="on-end-folder">
          Quem vê ao terminar
        </label>
        <span className="on-end-field">
          <select id="on-end-folder" className="btn on-end" data-el="quem-ve-ao-terminar" value={onEndFolderId} onChange={(event) => void changeOnEnd(event.target.value)}>
            <option value="">Ao terminar: só você</option>
            {folders.map((folder) => (
              <option key={folder.id} value={folder.id}>
                Ao terminar: time {folder.name}
              </option>
            ))}
          </select>
          <span className="btn on-end-short" aria-hidden="true">
            {onEndFolder ? <PeopleIcon size={14} /> : <LockIcon size={14} />}
            <span className="on-end-short-label">{onEndFolder ? onEndFolder.name : "Só você"}</span>
            <ChevronDownIcon />
          </span>
        </span>
        <button type="button" className="btn primary hide-mobile" data-el="compartilhar" onClick={() => setSharing(true)}>
          Compartilhar
        </button>
        <MoreMenu>
          {(close) => (
            <>
              <CopyMenuItem label="Copiar aviso" dataEl="opcao-copiar-aviso" onCopy={copyConsent} close={close} />
              {canAddTab ? (
                <button
                  type="button"
                  className="menu-opt"
                  role="menuitem"
                  data-el="opcao-gravar-aba"
                  onClick={() => {
                    close();
                    recorder.openTabDialog(meeting.id);
                  }}
                >
                  <SoundIcon />
                  Gravar o som de uma aba
                </button>
              ) : null}
              <button
                type="button"
                className="menu-opt only-mobile-flex"
                role="menuitem"
                data-el="opcao-compartilhar"
                onClick={() => {
                  close();
                  setSharing(true);
                }}
              >
                <PeopleIcon />
                Compartilhar
              </button>
              <DeleteMenuItem blockedReason="Pare a gravação antes de excluir" onDelete={close} close={close} />
            </>
          )}
        </MoreMenu>
      </div>
      <div className="body">
        <div className="col note">
          <TitleField meetingId={meeting.id} initialTitle={meeting.title} editable />
          <div className="note-meta" data-el="meta">
            <span className="note-when" data-el="quando">
              {props.whenLabel}
            </span>
            <MeetingParticipants people={props.participants} meetingId={meeting.id} canManage live />
            <FolderPicker meetingId={meeting.id} choices={folderChoices} onChoicesChange={setFolderChoices} />
          </div>
          {waitingForSource ? null : (
            <section className={recorder.paused || stoppedAt !== null ? "rec-card paused" : "rec-card"} data-el="gravacao">
              <div className="rec-card-head">
                {recorder.paused || stoppedAt !== null ? <PauseIcon /> : <span className="rec-dot" aria-hidden="true" />}
                <span className="rec-card-state">{stopping ? "Parando" : stoppedAt !== null ? "Parada" : recorder.paused ? "Pausada" : "Gravando"}</span>
                <span className="rec-card-time" data-el="tempo-celular">
                  {elapsedClock(elapsedSeconds)}
                </span>
              </div>
              <div className={meterMoves && stoppedAt === null ? "rec-card-wave moving" : "rec-card-wave"} aria-hidden="true">
                {WAVE_HEIGHTS.map((height, index) => (
                  <i key={index} style={{ height }} />
                ))}
              </div>
              {recorder.screenAwake ? (
                <p className="rec-card-foot" data-el="tela-acesa">
                  A tela fica acesa enquanto o ZumZum grava
                </p>
              ) : null}
            </section>
          )}
          <div className="note-ctl" data-el="abas">
            <div className="segmented" role="tablist" aria-label="O que a nota mostra" data-el="notas-ou-resumo">
              <button type="button" role="tab" id="ver-notas" aria-selected={showingNotes} aria-controls="conteudo-da-nota" className={showingNotes ? "on" : undefined} data-el="ver-notas" onClick={() => setContent("notes")}>
                Notas
              </button>
              <button
                type="button"
                role="tab"
                id="ver-resumo"
                aria-selected={content === "summary"}
                aria-controls="conteudo-da-nota"
                className={content === "summary" ? "on hide-mobile" : "hide-mobile"}
                data-el="ver-resumo"
                onClick={() => setContent("summary")}
              >
                Resumo
              </button>
              <button type="button" role="tab" id="ver-ao-vivo" aria-selected={showingLive} aria-controls="conteudo-da-nota" className={showingLive ? "on only-mobile" : "only-mobile"} data-el="ver-transcricao" onClick={() => setContent("live")}>
                Transcrição
              </button>
            </div>
            {templates.length > 0 ? (
              <label className="select-with-icon model-select hide-mobile">
                <NotesIcon size={14} />
                <span className="sr-only">Modelo do resumo</span>
                <select className="btn sm" data-el="modelo-notas" value={templateId} onChange={(event) => void changeTemplate(event.target.value)}>
                  {templates.map((template) => (
                    <option key={template.id} value={template.id}>
                      Modelo: {template.name}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </div>
          <div id="conteudo-da-nota" role="tabpanel" aria-labelledby={showingNotes ? "ver-notas" : showingLive ? "ver-ao-vivo" : "ver-resumo"}>
            <div className="note-notices">
              {microphoneNotice ? (
                <NoteNotice
                  className={stoppedAt !== null ? "hide-mobile" : undefined}
                  tone="error"
                  role="alert"
                  dataEl="erro-microfone"
                  title={microphoneNotice.title}
                  detail={microphoneNotice.detail}
                  action={
                    <span className="notice-actions">
                      <button type="button" className="btn" data-el="tentar-microfone-de-novo" onClick={() => void recorder.retryMicrophone(meeting.id)}>
                        Tentar de novo
                      </button>
                      {recorder.recordingKind === "mic-and-tab" ? (
                        <button type="button" className="btn ghost" data-el="gravar-so-a-aba" onClick={() => void recordTabOnly()}>
                          Gravar só o som da aba
                        </button>
                      ) : null}
                    </span>
                  }
                />
              ) : null}
              {tabNotice ? (
                <NoteNotice
                  tone="error"
                  role="alert"
                  dataEl="aba-parou"
                  title={tabNotice.title}
                  detail={tabNotice.detail}
                  action={
                    <button type="button" className="btn" data-el="escolher-aba-de-novo" onClick={() => recorder.openTabDialog(meeting.id)}>
                      Escolher a aba
                    </button>
                  }
                />
              ) : null}
              {hearingProblem ? <NoteNotice tone="warn" role="status" dataEl="aviso-escuta" title={HEARING_MESSAGES[hearingProblem].title} detail={withoutFinalPeriod(HEARING_MESSAGES[hearingProblem].detail)} /> : null}
              {fromMeetCaptions && captionsOffSeconds >= CAPTIONS_STALE_SECONDS ? (
                <NoteNotice
                  tone="warn"
                  role="alert"
                  dataEl="erro-legenda-parou"
                  title={`As legendas do Meet pararam há ${captionsOffSeconds} segundos`}
                  detail={'Reative em "Ativar legendas" no Meet. O que já foi dito está guardado'}
                />
              ) : null}
              {isAudio && (recorder.offline || recorder.queuedChunks > 1) ? (
                <NoteNotice
                  tone="info"
                  role="status"
                  dataEl="erro-sem-conexao"
                  icon={<LaptopIcon />}
                  title="Sem conexão agora"
                  detail="Pode seguir com a reunião. O ZumZum continua gravando, guarda tudo neste computador e envia sozinho quando a conexão voltar"
                />
              ) : null}
              {isAudio && !recordingHere && !stopping && recorder.autoStoppingMeetingId !== meeting.id ? (
                <NoteNotice
                  tone="warn"
                  role="alert"
                  dataEl="aviso-pagina-sem-som"
                  title="Esta página não está mais ouvindo o som"
                  detail="A gravação de áudio para quando a página é recarregada ou fechada. O que já foi enviado está guardado. Pare para gerar as notas"
                />
              ) : null}
              {error ? <NoteNotice tone="error" role="alert" dataEl="erro-acao" title={withoutFinalPeriod(error)} /> : null}
              {content !== "summary" ? null : (
                <NoteNotice tone="info" role="status" dataEl="aviso-ainda-gravando" icon={<RecordingDot />} title="Esta reunião ainda está sendo gravada" detail="O resumo aparece aqui quando a gravação parar" />
              )}
            </div>
            {showingNotes ? (
              <>
                <label className="sr-only" htmlFor="recording-notes">
                  Suas anotações
                </label>
                <textarea
                  ref={notesRef}
                  id="recording-notes"
                  className="notes-editor recording-notes"
                  data-el="minhas-notas"
                  value={notes}
                  maxLength={100000}
                  onChange={(event) => setNotes(event.target.value)}
                  placeholder="Escreva suas anotações"
                />
                <p className="muted small" data-el="estado-anotacoes" aria-live="polite">
                  {saveFailed ? "Não consegui salvar agora. Tento de novo quando você escrever." : null}
                </p>
              </>
            ) : null}
            {showingLive ? (
              <div className="live-inline" data-el="transcricao-celular">
                <LiveLines lines={lines} liveKey={liveKey} liveTranscript={liveTranscript} />
              </div>
            ) : null}
          </div>
        </div>
      </div>
      {stoppedAt !== null ? (
        <>
          <div className="m-scrim only-mobile" aria-hidden="true" />
          <section className="m-sheet only-mobile" role="alertdialog" aria-labelledby="gravacao-parou-titulo" aria-describedby="gravacao-parou-texto" data-el="aviso-gravacao-parou">
            <span className="m-sheet-grab" aria-hidden="true" />
            <span className="m-sheet-icon warn" aria-hidden="true">
              <LockIcon size={20} />
            </span>
            <h2 id="gravacao-parou-titulo" className="m-sheet-title">
              A gravação parou às {clockTime(new Date(stoppedAt).toISOString())}
            </h2>
            <p id="gravacao-parou-texto" className="m-sheet-text">
              O microfone foi desligado, talvez porque a tela bloqueou. O que foi gravado até ali está guardado nesta nota.
            </p>
            <div className="m-sheet-actions">
              <button type="button" className="m-btn primary" data-el="continuar-gravando" onClick={() => void recorder.retryMicrophone(meeting.id)}>
                <MicIcon size={20} />
                Continuar gravando
              </button>
              <button type="button" className="m-btn" data-el="parar-e-resumir" onClick={() => void stop()}>
                Parar e resumir
              </button>
            </div>
            <Link href={LOCKED_SCREEN_SETTINGS} className="m-sheet-link" data-el="gravar-com-a-tela-bloqueada">
              <LockIcon size={16} />
              Como gravar com a tela bloqueada
              <ChevronRightIcon />
            </Link>
          </section>
        </>
      ) : null}
      {panelOpen ? (
        <section className="tpanel live-panel" id={LIVE_PANEL_ID} role="dialog" aria-modal="false" aria-labelledby="live-transcript-title" data-el="painel-transcricao">
          <div className="tpanel-head">
            <b id="live-transcript-title">Transcrição ao vivo</b>
            <button type="button" className="icon-btn" data-el="fechar-transcricao" aria-label="Fechar a transcrição" onClick={() => setPanelOpen(false)}>
              <CloseIcon size={16} />
            </button>
          </div>
          <LiveLines lines={lines} liveKey={liveKey} liveTranscript={liveTranscript} />
          <p className="live-foot" data-el="aviso-fonte">
            <CheckIcon color="var(--accent-text)" />
            {sourceNoticeOf(meeting)}
          </p>
        </section>
      ) : null}
      {waitingForSource ? null : (
        <div className="dock recording-dock" data-el="barra-gravacao">
          <div className="sound-pill" data-el="som-da-reuniao">
            <button
              type="button"
              className={panelOpen ? "sound-btn recording-time on" : "sound-btn recording-time"}
              data-el="abrir-transcricao"
              aria-label={timeLabel}
              aria-expanded={panelOpen}
              aria-controls={panelOpen ? LIVE_PANEL_ID : undefined}
              onClick={() => setPanelOpen((current) => !current)}
            >
              <span className={meterMoves ? "meter moving" : "meter still"} data-el="nivel" aria-hidden="true">
                {Array.from({ length: METER_BARS }, (_, index) => (
                  <b key={index} />
                ))}
              </span>
              <span data-el="tempo">{elapsedClock(elapsedSeconds)}</span>
              <span className={panelOpen ? "sound-chev" : "sound-chev up"} aria-hidden="true">
                <ChevronDownIcon />
              </span>
            </button>
          </div>
          <div className="sound-pill recording-controls" data-el="controles-gravacao">
            {canPause ? (
              <button
                type="button"
                className="icon-btn recording-pause"
                data-el="pausar"
                aria-label={recorder.paused ? "Continuar" : "Pausar"}
                disabled={stopping}
                onClick={recorder.paused ? recorder.resume : recorder.pause}
              >
                {recorder.paused ? <PlayIcon /> : <PauseIcon />}
              </button>
            ) : null}
            <button type="button" className="btn rec" data-el="parar" disabled={stopping} onClick={() => void stop()}>
              <StopSquare />
              {stopping ? (stopsInDesktopApp ? "Terminando de transcrever" : "Parando") : "Parar"}
            </button>
          </div>
        </div>
      )}
      {sharing ? <ShareDialog meeting={meeting} folders={folders} onClose={() => setSharing(false)} /> : null}
      {choosingTab ? (
        <TabAudioDialog
          onMicrophoneOnly={recorder.closeTabDialog}
          onTab={(stream) => {
            recorder.closeTabDialog();
            recorder.addSource(meeting.id, "tab", stream);
          }}
        />
      ) : null}
    </main>
  );
}

function LiveLines({ lines, liveKey, liveTranscript }: { lines: ClientLine[]; liveKey: string | null; liveTranscript: boolean }) {
  const bodyRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    const body = bodyRef.current;
    if (body) body.scrollTop = body.scrollHeight;
  }, [lines]);

  return (
    <div className="live-body" ref={bodyRef} data-el="transcricao-ao-vivo" aria-live="off">
      {lines.length === 0 ? (
        <p className="tpanel-note">
          {liveTranscript ? "As falas aparecem aqui conforme a conversa acontece." : "A transcrição e a nota chegam alguns minutos depois do fim da reunião."}
        </p>
      ) : (
        <div className="said-list">
          <TranscriptLines grouped lines={lines} liveKey={liveKey} />
        </div>
      )}
    </div>
  );
}
