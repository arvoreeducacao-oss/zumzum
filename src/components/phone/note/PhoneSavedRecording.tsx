"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { WAITING_CHECK_MS } from "@/lib/sealed-view";
import type { ClientMeeting, ClientPersonalFolder } from "../../meeting-types";
import { usePhoneRecorder } from "../recording/PhoneRecorder";
import { SendingCard, trailAt } from "../recording/SendingCard";
import { useMeetingsOnThisPhone } from "../use-queued-parts";
import { NoteCard } from "./NoteCard";
import { NoteFrame } from "./NoteFrame";
import type { ShareSetup } from "./ShareSheet";

type PhoneSavedRecordingProps = {
  meeting: ClientMeeting;
  title: string;
  when: string;
  participants: NoteParticipant[];
  personalFolders: ClientPersonalFolder[];
  share: ShareSetup;
  openShare: boolean;
  erasedOn: string | null;
};

export function PhoneSavedRecording({ meeting, title, when, participants, personalFolders, share, openShare, erasedOn }: PhoneSavedRecordingProps) {
  const router = useRouter();
  const sending = useMeetingsOnThisPhone().has(meeting.id);
  const kept = usePhoneRecorder().waiting.find((recording) => recording.meetingId === meeting.id) ?? null;

  useEffect(() => {
    const again = () => {
      if (document.visibilityState === "visible" && navigator.onLine) router.refresh();
    };
    const timer = setInterval(again, WAITING_CHECK_MS);
    document.addEventListener("visibilitychange", again);
    return () => {
      clearInterval(timer);
      document.removeEventListener("visibilitychange", again);
    };
  }, [router]);

  const card =
    kept || sending ? (
      <SendingCard refused={kept?.refused ? kept : null} />
    ) : (
      <NoteCard
        title="Esperando o computador"
        detail={`O ZumZum do seu computador escreve o resumo. Com ele aberto, leva poucos minutos.${erasedOn ? ` Se ele não abrir, a gravação se apaga em ${erasedOn}.` : ""}`}
        tone="warn"
        trail={trailAt(2)}
        dataEl="esperando-o-computador"
      />
    );

  return (
    <NoteFrame meeting={meeting} title={title} when={when} isOwner canShare canManagePeople={false} sealed sharedBy={null} people={participants} personalFolders={personalFolders} share={share} openShare={openShare}>
      {card}
    </NoteFrame>
  );
}
