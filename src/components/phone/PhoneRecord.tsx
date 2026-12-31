"use client";

import Link from "next/link";
import { useState } from "react";
import { haptic } from "@/lib/haptics";
import type { NearbyMeeting } from "@/lib/live-recording";
import { GROW_FROM_RECORD_BUTTON, LOCKED_SCREEN_SETTINGS, type NewRecording, useRecorder } from "../RecorderProvider";
import { PhoneIcon } from "./PhoneIcon";
import { PhoneSheet } from "./PhoneSheet";
import { usePhoneRecorder } from "./recording/PhoneRecorder";

type Choice = { near: NearbyMeeting | null };

export function PhoneRecordButton() {
  const { sealsRecordings } = useRecorder();
  const recorder = usePhoneRecorder();
  const [choice, setChoice] = useState<Choice | null>(null);
  if (recorder.live !== null) return null;

  const record = (recording?: NewRecording) => () => {
    setChoice(null);
    haptic("hold");
    try {
      sessionStorage.setItem(GROW_FROM_RECORD_BUTTON, "1");
    } catch {}
    recorder.start(recording);
  };
  const press = () => {
    if (recorder.inApp) recorder.start();
    else setChoice({ near: recorder.nearby() });
  };
  const promise = sealsRecordings ? "As notas ficam prontas no app do computador. A tela fica acesa até você parar." : "A transcrição aparece ao vivo. A tela fica acesa até você parar.";

  return (
    <>
      <div className="ph-veil" aria-hidden="true" />
      <button
        type="button"
        className="ph-rec"
        data-el="gravar"
        aria-haspopup={recorder.inApp ? undefined : "dialog"}
        aria-expanded={recorder.inApp ? undefined : choice !== null}
        aria-busy={recorder.asking || undefined}
        disabled={recorder.asking}
        onClick={press}
      >
        <PhoneIcon name="microphone-fill" size={22} />
        Gravar
      </button>
      {choice ? (
        <PhoneSheet title="Como você quer gravar?" dataEl="escolher-como-gravar" onClose={() => setChoice(null)}>
          {choice.near ? (
            <button type="button" className="ph-op" data-autofocus data-el="gravar-a-reuniao" onClick={record({ title: choice.near.title, calendarEventId: choice.near.id })}>
              <PhoneIcon name="microphone-fill" />
              <span className="ph-grow">
                Gravar esta reunião
                <small>{choice.near.title}</small>
              </span>
            </button>
          ) : null}
          <button type="button" className="ph-op" data-autofocus={choice.near ? undefined : ""} data-el="gravar-aqui" onClick={record()}>
            <PhoneIcon name="microphone-fill" />
            <span className="ph-grow">
              {choice.near ? "Gravar outra conversa" : "Gravar aqui"}
              <small>{promise}</small>
            </span>
          </button>
          <Link href={LOCKED_SCREEN_SETTINGS} className="ph-op" data-el="gravar-com-a-tela-bloqueada" onClick={() => setChoice(null)}>
            <PhoneIcon name="lock" />
            <span className="ph-grow">
              Com a tela bloqueada
              <small>Pelo gravador do celular. A nota chega quando você mandar o áudio.</small>
            </span>
            <PhoneIcon name="caret-right" size={16} />
          </Link>
        </PhoneSheet>
      ) : null}
    </>
  );
}
