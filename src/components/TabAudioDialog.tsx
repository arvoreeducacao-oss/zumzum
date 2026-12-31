"use client";

import { useState } from "react";
import { SoundIcon } from "./icons";
import { Modal } from "./Modal";

export type TabAudioCapture = { stream: MediaStream } | { problem: string } | null;

const TAB_WITHOUT_SOUND = 'A aba entrou sem som. Escolha de novo e deixe ligado "Compartilhar áudio da aba".';
const TAB_UNSUPPORTED = "Este navegador não deixa gravar o som de uma aba. Use o Chrome no computador.";

export async function captureTabAudio(): Promise<TabAudioCapture> {
  if (!navigator.mediaDevices?.getDisplayMedia) return { problem: TAB_UNSUPPORTED };
  let display: MediaStream;
  try {
    display = await navigator.mediaDevices.getDisplayMedia({ video: { displaySurface: "browser" }, audio: true });
  } catch {
    return null;
  }
  const audio = display.getAudioTracks();
  display.getVideoTracks().forEach((track) => track.stop());
  if (audio.length === 0) return { problem: TAB_WITHOUT_SOUND };
  return { stream: new MediaStream(audio) };
}

type Props = { onMicrophoneOnly: () => void; onTab: (stream: MediaStream) => void };

export function TabAudioDialog({ onMicrophoneOnly, onTab }: Props) {
  const [picking, setPicking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);

  async function pickTab() {
    setPicking(true);
    setProblem(null);
    const captured = await captureTabAudio();
    setPicking(false);
    if (!captured) return;
    if ("problem" in captured) {
      setProblem(captured.problem);
      return;
    }
    onTab(captured.stream);
  }

  return (
    <Modal
      title="Em qual aba está a reunião?"
      description="O microfone já está gravando. Escolha a aba da chamada para o ZumZum ouvir também quem está do outro lado."
      dataEl="dialogo-escolher-aba"
      onClose={onMicrophoneOnly}
      width={520}
    >
      <p className="tab-hint" data-el="dica-audio">
        <SoundIcon size={14} />
        Na janela do Chrome, deixe ligado &quot;Compartilhar áudio da aba&quot;.
      </p>
      {problem ? (
        <p className="tab-problem" role="alert" data-el="erro-aba">
          {problem}
        </p>
      ) : null}
      <div className="row" style={{ marginTop: 18, justifyContent: "flex-end" }}>
        <button type="button" className="btn ghost" data-el="so-o-microfone" onClick={onMicrophoneOnly}>
          Só o microfone
        </button>
        <button type="button" className="btn primary" data-el="escolher-aba" disabled={picking} onClick={() => void pickTab()}>
          Escolher a aba
        </button>
      </div>
    </Modal>
  );
}
