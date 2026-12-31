"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState, type ComponentProps } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { elapsedClock } from "@/lib/format";
import { CheckIcon, ChevronDownIcon, PauseIcon, SoundIcon } from "./icons";
import type { ClientMeeting } from "./meeting-types";
import { NoteNotice, withoutFinalPeriod } from "./NoteNotice";
import { useRecorder } from "./RecorderProvider";
import { RecordingView } from "./RecordingView";
import { TabAudioDialog } from "./TabAudioDialog";
import { HEARING_MESSAGES } from "@/lib/recording-hearing";

const WAVE_HEIGHTS = [14, 30, 22, 42, 26, 36, 18, 32, 12, 24, 8];

function hintOf(sources: string[], mobile: boolean): string {
  if (sources.includes("tab") && sources.includes("mic")) return "Pelo microfone e pelo som da aba da chamada. Mantenha esta aba aberta até terminar.";
  if (sources.includes("tab")) return "Pelo som da aba da chamada. Mantenha esta aba aberta até terminar.";
  return mobile ? "Pelo microfone do celular. Mantenha o ZumZum aberto até terminar." : "Pelo microfone deste computador. Mantenha esta aba aberta até terminar.";
}

function noticeParts(message: string): { title: string; detail: string | null } {
  const end = message.indexOf(". ");
  if (end < 0) return { title: withoutFinalPeriod(message), detail: null };
  return { title: message.slice(0, end), detail: withoutFinalPeriod(message.slice(end + 2)) };
}

export function RecordingScreen({ sealedOnServer, ...props }: ComponentProps<typeof RecordingView> & { sealedOnServer: boolean }) {
  const recorder = useRecorder();
  if (sealedOnServer || recorder.sealedMeetingId === props.meeting.id) return <SealedRecordingView meeting={props.meeting} serverNow={props.serverNow} />;
  return <RecordingView {...props} />;
}

export function SealedRecordingView({ meeting, serverNow }: { meeting: ClientMeeting; serverNow: string }) {
  const router = useRouter();
  const recorder = useRecorder();
  const [clockOffset] = useState(() => new Date(serverNow).getTime() - Date.now());
  const [nowMillis, setNowMillis] = useState(() => new Date(serverNow).getTime());
  const [mobile, setMobile] = useState(false);
  const [stopping, setStopping] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const recordingHere = recorder.activeMeetingId === meeting.id;
  const paused = recordingHere && recorder.paused;
  const microphoneProblem = recordingHere && recorder.microphoneProblem?.meetingId === meeting.id ? recorder.microphoneProblem : null;
  const choosingTab = recordingHere && recorder.tabDialogFor === meeting.id;
  const canAddTab = recordingHere && !stopping && recorder.recordingKind === "mic-and-tab" && !recorder.activeSources.includes("tab");
  const moving = recordingHere && recorder.hearing && !paused && !stopping;

  useEffect(() => {
    const timer = setInterval(() => setNowMillis(Date.now() + clockOffset), 1000);
    return () => clearInterval(timer);
  }, [clockOffset]);

  useEffect(() => {
    const query = window.matchMedia("(max-width: 860px)");
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener("change", update);
    return () => query.removeEventListener("change", update);
  }, []);

  async function stop() {
    setStopping(true);
    setError(null);
    try {
      if (recordingHere) await recorder.stopAndFlush();
      await api(`/api/meetings/${meeting.id}/stop`, { body: {} });
      router.refresh();
    } catch (caught) {
      setError(errorMessage(caught));
      setStopping(false);
    }
  }

  const elapsedSeconds = Math.max(0, Math.floor((nowMillis - new Date(meeting.startedAt).getTime()) / 1000));
  const microphoneNotice = microphoneProblem ? noticeParts(microphoneProblem.message) : null;
  const hearingProblem = recordingHere && !stopping && !microphoneProblem && recorder.hearingNotice?.meetingId === meeting.id ? recorder.hearingNotice.problem : null;
  const tabNotice = recordingHere && !stopping && recorder.tabProblem?.meetingId === meeting.id ? noticeParts(recorder.tabProblem.message) : null;
  const state = stopping ? "Guardando" : paused ? "Pausada" : "Gravando";

  return (
    <main className="main sealed-rec" data-el="gravacao-trancada">
      <div className="sealed-rec-top">
        <Link href="/" className="m-ib only-mobile" data-el="minimizar" aria-label="Encolher a gravação">
          <ChevronDownIcon />
        </Link>
        <span className="sp" />
        <span className={paused ? "chip" : "chip r"} data-el="estado-gravacao">
          {paused ? <PauseIcon size={12} /> : <span className="rec-dot" aria-hidden="true" />}
          {state}
        </span>
      </div>
      <div className="sealed-rec-body">
        <span className="sealed-rec-timer" data-el="tempo" role="timer" aria-live="off">
          {elapsedClock(elapsedSeconds)}
        </span>
        <span className={moving ? "sealed-rec-wave moving" : "sealed-rec-wave"} aria-hidden="true">
          {WAVE_HEIGHTS.map((height, index) => (
            <i key={index} style={{ height }} />
          ))}
        </span>
        <p className="sealed-rec-hint" data-el="dica">
          {recordingHere ? hintOf(recorder.activeSources, mobile) : "A gravação começou em outra aba ou aparelho. Termine por lá ou aqui."}
        </p>
        {microphoneNotice ? (
          <NoteNotice
            tone="error"
            role="alert"
            dataEl="erro-microfone"
            title={microphoneNotice.title}
            detail={microphoneNotice.detail}
            action={
              <button type="button" className="btn" data-el="tentar-microfone-de-novo" onClick={() => void recorder.retryMicrophone(meeting.id)}>
                Tentar de novo
              </button>
            }
          />
        ) : null}
        {hearingProblem ? <NoteNotice tone="warn" role="status" dataEl="aviso-escuta" title={HEARING_MESSAGES[hearingProblem].title} detail={withoutFinalPeriod(HEARING_MESSAGES[hearingProblem].detail)} /> : null}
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
        {error ? <NoteNotice tone="error" role="alert" dataEl="erro-terminar" title={withoutFinalPeriod(error)} /> : null}
      </div>
      <div className="sealed-rec-controls">
        <button type="button" className="btn lg rec sealed-rec-stop" data-el="terminar-gravacao" disabled={stopping} onClick={() => void stop()}>
          <span className="sealed-rec-square" aria-hidden="true" />
          {stopping ? "Guardando a gravação" : "Terminar gravação"}
        </button>
        {recordingHere ? (
          <button type="button" className="btn ghost lg" data-el="pausar" disabled={stopping} onClick={paused ? recorder.resume : recorder.pause}>
            {paused ? "Continuar" : "Pausar"}
          </button>
        ) : null}
        {canAddTab ? (
          <button type="button" className="btn ghost" data-el="gravar-aba" onClick={() => recorder.openTabDialog(meeting.id)}>
            <SoundIcon />
            Gravar o som de uma aba
          </button>
        ) : null}
      </div>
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

export function SealedRecordingSaved({ when }: { when: string }) {
  const recorder = useRecorder();

  return (
    <main className="main sealed-rec" data-el="gravacao-guardada">
      <div className="sealed-rec-top">
        <Link href="/" className="m-ib only-mobile" data-el="voltar" aria-label="Voltar para as gravações">
          <ChevronDownIcon />
        </Link>
      </div>
      <div className="sealed-rec-body">
        <span className="sealed-rec-done" aria-hidden="true">
          <CheckIcon color="currentColor" />
        </span>
        <h1 className="sealed-rec-title">Gravação guardada</h1>
        <p className="sealed-rec-hint">As notas ficam prontas quando você abrir o ZumZum no computador.</p>
        <span className="chip" data-el="quando">
          {when}
        </span>
      </div>
      <div className="sealed-rec-controls">
        <button type="button" className="btn primary lg" data-el="nova-gravacao" disabled={recorder.activeMeetingId !== null || recorder.starting} onClick={() => recorder.openNewRecording()}>
          Nova gravação
        </button>
        <Link href="/" className="btn ghost lg" data-el="ver-as-gravacoes">
          Ver as gravações
        </Link>
      </div>
    </main>
  );
}
