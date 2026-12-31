"use client";

import { useRef, useState } from "react";
import { refusalReason } from "@/lib/app-recorder";
import { type HearingProblem } from "@/lib/recording-hearing";
import { messageParts } from "@/lib/live-recording";
import { whenLabel } from "@/lib/format";
import { haptic } from "@/lib/haptics";
import { useRecorder } from "../../RecorderProvider";
import { useDialogKeyboard } from "../../use-dialog-keyboard";
import { FolderSheet } from "../FolderSheet";
import type { PhoneIconName } from "../icon-paths";
import { NoteMenu, type NoteMenuItem } from "../note/NoteMenu";
import { foldersLabel } from "../note/NoteHead";
import { PhoneIcon } from "../PhoneIcon";
import { PhoneSheet } from "../PhoneSheet";
import { usePhoneToast } from "../PhoneToast";
import { useCloseOnBack } from "../use-close-on-back";
import { OnEndSheet } from "./OnEndSheet";
import { type LiveRecording, usePhoneRecorder } from "./PhoneRecorder";
import { RecordedTime } from "./RecordedTime";
import { RecordingWave } from "./RecordingWave";
import { saveOnEnd, useRecordingSetup } from "./use-recording-setup";

type Notice = { icon: PhoneIconName; title: string; detail: string | null; silent: boolean; retry: boolean };
type Sheet = "menu" | "on-end" | "folder";

const HEARING: Record<HearingProblem, Omit<Notice, "icon">> = {
  "microphone-stopped": { title: "O microfone parou de mandar som", detail: null, silent: true, retry: true },
  "nothing-heard": { title: "Não estou ouvindo nada", detail: "A gravação continua, mas pode sair vazia.", silent: true, retry: false },
  "quiet-microphone": { title: "Não ouço o seu microfone", detail: null, silent: true, retry: true },
  "no-words": { title: "Ouço som, mas nenhuma fala virou texto", detail: "A gravação continua. Fale mais perto do microfone.", silent: false, retry: false },
};

const OFFLINE: Notice = { icon: "wifi-slash", title: "Sem internet", detail: "O áudio fica no celular.", silent: false, retry: false };
const CUT: Notice = { icon: "microphone-slash", title: "O celular cortou o microfone", detail: "Deixe o ZumZum aberto e a tela ligada.", silent: true, retry: true };
const BUSY: Notice = { icon: "microphone-slash", title: "Outro app está usando o microfone", detail: "Volto a ouvir quando ele soltar.", silent: true, retry: false };

function useStageNotice(live: LiveRecording): Notice | null {
  const browser = useRecorder();
  const { offline } = usePhoneRecorder();
  if (live.through === "app") {
    if (live.muted) return BUSY;
    if (live.refused !== null) return { icon: "wifi-slash", title: "O ZumZum não recebeu", detail: refusalReason(live.refused) ?? "O áudio fica no celular.", silent: false, retry: false };
    return offline ? OFFLINE : null;
  }
  const cut = browser.microphoneProblem?.meetingId === live.meetingId ? browser.microphoneProblem : null;
  if (cut?.cutAt) return CUT;
  const problem = browser.hearingNotice?.meetingId === live.meetingId ? browser.hearingNotice.problem : null;
  if (problem) return { icon: "microphone-slash", ...HEARING[problem] };
  return offline ? OFFLINE : null;
}

function MicrophoneSheet({ meetingId, message, onLeave }: { meetingId: string; message: string; onLeave: () => void }) {
  const { retryMicrophone } = useRecorder();
  const [trying, setTrying] = useState(false);
  const { title, detail } = messageParts(message);
  const again = () => {
    setTrying(true);
    void retryMicrophone(meetingId).finally(() => setTrying(false));
  };
  return (
    <PhoneSheet title={title} dataEl="erro-microfone" onClose={onLeave}>
      <div className="ph-trouble">
        <PhoneIcon name="microphone-slash" size={40} />
        {detail ? <p>{detail}</p> : null}
      </div>
      <div className="ph-act">
        <button type="button" className="ph-bt press ph-grow" data-el="agora-nao" onClick={onLeave}>
          Agora não
        </button>
        <button type="button" className="ph-bt w ph-grow" data-autofocus data-el="tentar-microfone-de-novo" disabled={trying} onClick={again}>
          Tentar de novo
        </button>
      </div>
    </PhoneSheet>
  );
}

export function RecordingStage({ live, onShrink }: { live: LiveRecording; onShrink: () => void }) {
  const stageRef = useRef<HTMLElement>(null);
  const recorder = usePhoneRecorder();
  const browser = useRecorder();
  const toast = usePhoneToast();
  const notice = useStageNotice(live);
  const { setup, reload, change } = useRecordingSetup(live.meetingId);
  const [sheet, setSheet] = useState<Sheet | null>(null);
  useDialogKeyboard(stageRef, onShrink);
  useCloseOnBack(onShrink);

  const { meetingId, paused } = live;
  const silent = notice?.silent === true;
  const refusedMicrophone = live.through === "browser" && browser.microphoneProblem?.meetingId === meetingId && browser.microphoneProblem.cutAt === null ? browser.microphoneProblem : null;
  const team = setup?.folders.find((folder) => folder.id === setup.onEndFolderId) ?? null;
  const folder = foldersLabel(setup?.personalFolders ?? []);
  const close = () => setSheet(null);

  async function copyNotice() {
    try {
      await navigator.clipboard.writeText(browser.consentMessage);
      haptic("tap");
      toast({ text: "Aviso copiado" });
    } catch {
      haptic("wrong");
      toast({ text: "Não consegui copiar o aviso." });
    }
  }

  const items: NoteMenuItem[] = [
    { id: "opcao-copiar-aviso", icon: "copy", label: "Copiar aviso", run: () => void copyNotice() },
    ...(setup ? [{ id: "opcao-ao-terminar", icon: "users-three" as const, label: "Quem vê ao terminar", opens: true, run: () => setSheet("on-end") }] : []),
    ...(meetingId ? [{ id: "opcao-pasta", icon: "folder" as const, label: "Guardar em pasta", opens: true, run: () => setSheet("folder") }] : []),
  ];

  return (
    <section ref={stageRef} className="ph-stage" role="dialog" aria-modal="true" aria-label="Gravação" data-el="gravacao">
      <header className="ph-nav">
        <button type="button" className="ph-back ph-glass" aria-label="Encolher e continuar gravando" data-el="minimizar" onClick={onShrink}>
          <PhoneIcon name="caret-down" />
        </button>
        <button type="button" className="ph-back ph-glass end" aria-label="Mais opções" aria-haspopup="menu" aria-expanded={sheet === "menu"} data-el="mais-opcoes" onClick={() => setSheet("menu")}>
          <PhoneIcon name="dots-three" size={28} />
        </button>
      </header>
      <div className="ph-head">
        <p className="ph-num">{whenLabel(new Date(live.clock.startedAt).toISOString())}</p>
        <h1 data-el="titulo">{live.title}</h1>
        {setup && meetingId ? (
          <div className="ph-chips">
            <button type="button" className="ph-chip" aria-haspopup="dialog" aria-label={`Quem vê ao terminar: ${team?.name ?? "Só você"}`} data-el="quem-ve" onClick={() => setSheet("on-end")}>
              <span>
                <PhoneIcon name={team ? "users-three" : "lock"} size={18} />
                <span className="ph-cut">{team?.name ?? "Só você"}</span>
              </span>
            </button>
            <button type="button" className="ph-chip" aria-haspopup="dialog" aria-label={folder ? `Pasta: ${folder}` : "Guardar em pasta"} data-el="guardar-em-pasta" onClick={() => setSheet("folder")}>
              <span>
                <PhoneIcon name={folder ? "folder" : "folder-simple-plus"} size={folder ? 18 : 19} />
                {folder ? <span className="ph-cut">{folder}</span> : null}
              </span>
            </button>
          </div>
        ) : (
          <div className="ph-chips wait" aria-hidden="true" />
        )}
      </div>
      <div className="ph-listen">
        <RecordingWave through={live.through} hearing={browser.hearing} still={paused || silent || refusedMicrophone !== null} />
        <p className={silent || paused ? "off" : undefined}>{live.through === "app" ? "Pode bloquear a tela, a gravação continua." : "Mantenha o ZumZum aberto até terminar."}</p>
      </div>
      <div className="ph-controls">
        {notice ? (
          <div className="ph-notice ph-glass" role={notice.silent ? "alert" : "status"} data-el="aviso-gravacao">
            <PhoneIcon name={notice.icon} />
            <span className="ph-grow">
              {notice.title}
              {notice.detail ? <small>{notice.detail}</small> : null}
            </span>
            {notice.retry && meetingId ? (
              <button type="button" data-el="tentar-microfone-de-novo" onClick={() => void browser.retryMicrophone(meetingId)}>
                Tentar
              </button>
            ) : null}
          </div>
        ) : null}
        <div className="ph-dock ph-glass">
          <button type="button" className={paused ? "ph-round on" : "ph-round"} aria-label={paused ? "Continuar a gravação" : "Pausar a gravação"} data-autofocus data-el={paused ? "continuar" : "pausar"} onClick={paused ? recorder.resume : recorder.pause}>
            <PhoneIcon name={paused ? "play-fill" : "pause-fill"} size={26} />
          </button>
          <span className="ph-time ph-num" role="timer" aria-live="off" data-el="tempo">
            <RecordedTime clock={live.clock} />
            {paused || silent ? <small>{paused ? "Pausada" : "Sem som"}</small> : null}
          </span>
          <button type="button" className="ph-stop" data-el="terminar-gravacao" onClick={recorder.finish}>
            <PhoneIcon name="stop-fill" size={20} />
            Terminar
          </button>
        </div>
      </div>
      {sheet === "menu" ? <NoteMenu items={items} onDelete={null} onClose={close} /> : null}
      {sheet === "on-end" && setup && meetingId ? <OnEndSheet folders={setup.folders} chosen={setup.onEndFolderId} onChoose={(onEndFolderId) => saveOnEnd(meetingId, onEndFolderId).then(() => change({ onEndFolderId }))} onClose={close} /> : null}
      {sheet === "folder" && meetingId ? (
        <FolderSheet
          meetingId={meetingId}
          onClose={() => {
            close();
            reload();
          }}
        />
      ) : null}
      {refusedMicrophone && meetingId ? <MicrophoneSheet meetingId={meetingId} message={refusedMicrophone.message} onLeave={onShrink} /> : null}
    </section>
  );
}
