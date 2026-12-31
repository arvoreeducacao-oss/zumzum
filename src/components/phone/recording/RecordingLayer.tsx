"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { useRecorder } from "../../RecorderProvider";
import { PhoneIcon } from "../PhoneIcon";
import { useGoBack } from "../use-back";
import { type LiveRecording, meetingPath, usePhoneRecorder } from "./PhoneRecorder";
import { RecordedTime } from "./RecordedTime";
import { RecordingStage } from "./RecordingStage";
import { RecordingWave } from "./RecordingWave";
import { closeStage, isStageOpen, openStage, STAGE_PARAM, STAGE_VALUE } from "./stage-history";

function RecordingBar({ live, onOpen }: { live: LiveRecording; onOpen: () => void }) {
  const { pause, resume } = usePhoneRecorder();
  const { hearing } = useRecorder();
  const { paused, muted } = live;
  return (
    <>
      <div className="ph-veil" aria-hidden="true" />
      <section className="ph-dock ph-glass" aria-label="Gravação" data-el="gravacao-ao-fundo">
        <button type="button" className={paused ? "ph-round on" : "ph-round"} aria-label={paused ? "Continuar a gravação" : "Pausar a gravação"} data-el={paused ? "continuar" : "pausar"} onClick={paused ? resume : pause}>
          <PhoneIcon name={paused ? "play-fill" : "pause-fill"} size={26} />
        </button>
        <button type="button" className="now" data-el="abrir-gravacao" onClick={onOpen}>
          <span className="ph-grow">
            <b className="ph-cut">{paused ? "Gravação pausada" : "Gravando agora"}</b>
            <span className="s ph-num">
              <RecordedTime clock={live.clock} />
              <RecordingWave through={live.through} hearing={hearing} still={paused || muted} short />
            </span>
          </span>
          <span className="ph-hit" aria-hidden="true">
            <PhoneIcon name="caret-up" />
          </span>
        </button>
      </section>
    </>
  );
}

export function RecordingLayer() {
  const router = useRouter();
  const pathname = usePathname();
  const params = useSearchParams();
  const goHome = useGoBack("/");
  const { sealedMeetingId } = useRecorder();
  const { live, justStarted, stopArriving } = usePhoneRecorder();
  if (!live) return null;

  const path = live.meetingId === null ? null : meetingPath(live.meetingId);
  const onOwnPage = pathname === path;
  const sealed = live.through === "app" || sealedMeetingId === live.meetingId;
  if (!sealed && onOwnPage) return null;

  const shrink = () => {
    stopArriving();
    if (isStageOpen()) closeStage();
    else goHome();
  };
  if (sealed && (onOwnPage || justStarted || params.get(STAGE_PARAM) === STAGE_VALUE)) return <RecordingStage live={live} onShrink={shrink} />;
  return <RecordingBar live={live} onOpen={() => (sealed || path === null ? openStage() : router.push(path))} />;
}
