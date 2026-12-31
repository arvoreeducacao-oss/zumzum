"use client";

import { clockTime } from "@/lib/format";
import { haptic } from "@/lib/haptics";
import { useMeetingReminder } from "../../use-meeting-reminder";
import { PhoneIcon } from "../PhoneIcon";
import { usePhoneRecorder } from "./PhoneRecorder";

export function PhoneReminder() {
  const { live, asking, start } = usePhoneRecorder();
  const { current, dismiss } = useMeetingReminder();
  if (!current) return null;
  const record = () => {
    dismiss();
    haptic("hold");
    start({ title: current.title, calendarEventId: current.id });
  };
  return (
    <section className="ph-remind ph-glass" role="status" aria-live="polite" data-el="lembrete-agenda">
      <div className="ph-grow">
        <b>Já vai começar</b>
        <p>{current.title}</p>
        <p className="ph-num">Às {clockTime(current.startsAt)}</p>
      </div>
      <button type="button" className="ph-hit" aria-label="Fechar o lembrete" data-el="lembrete-fechar" onClick={dismiss}>
        <PhoneIcon name="x" size={20} />
      </button>
      <div className="ph-act">
        <a href={current.joinUrl} target="_blank" rel="noopener noreferrer" className="ph-bt press ph-grow" data-el="lembrete-entrar" onClick={() => haptic("tap")}>
          <PhoneIcon name="video-camera-fill" size={20} />
          Entrar
        </a>
        {live ? null : (
          <button type="button" className="ph-bt y ph-grow" data-el="lembrete-gravar" disabled={asking} onClick={record}>
            <PhoneIcon name="microphone-fill" size={20} />
            Gravar
          </button>
        )}
      </div>
    </section>
  );
}
