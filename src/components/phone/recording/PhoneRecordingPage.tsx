"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState, useSyncExternalStore } from "react";
import { api, errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { readRecordingHere } from "@/lib/live-recording";
import { WAITING_CHECK_MS } from "@/lib/sealed-view";
import { useRecorder } from "../../RecorderProvider";
import type { ClientMeeting, ClientPersonalFolder } from "../../meeting-types";
import { NoteCard } from "../note/NoteCard";
import { NoteFrame } from "../note/NoteFrame";
import type { ShareSetup } from "../note/ShareSheet";
import { usePhoneToast } from "../PhoneToast";
import { useMeetingsOnThisPhone } from "../use-queued-parts";
import { OnEndSheet } from "./OnEndSheet";
import { usePhoneRecorder } from "./PhoneRecorder";
import { SendingCard } from "./SendingCard";
import { saveOnEnd } from "./use-recording-setup";

type PhoneRecordingPageProps = {
  meeting: ClientMeeting;
  title: string;
  when: string;
  participants: NoteParticipant[];
  personalFolders: ClientPersonalFolder[];
  share: ShareSetup;
  openShare: boolean;
};

const never = () => () => undefined;

function useRefreshWhileWaiting(): void {
  const router = useRouter();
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
}

function OpenElsewhere({ meeting }: { meeting: ClientMeeting }) {
  const router = useRouter();
  const toast = usePhoneToast();
  const { appIsQuiet, close } = usePhoneRecorder();
  const startedHere = useSyncExternalStore(never, readRecordingHere, () => null) === meeting.id;
  const [stopping, setStopping] = useState(false);
  const onComputer = meeting.source !== "audio";

  async function stop() {
    haptic("tap");
    if (startedHere) {
      close(meeting.id);
      return;
    }
    setStopping(true);
    try {
      await api(`/api/meetings/${meeting.id}/stop`, { body: {} });
      router.refresh();
    } catch (caught) {
      haptic("wrong");
      toast({ text: errorMessage(caught) });
      setStopping(false);
    }
  }

  if (appIsQuiet && !onComputer && !startedHere) return <NoteCard title="Gravando" detail="Termine no aparelho que está gravando." tone="info" dataEl="gravando" />;

  return (
    <NoteCard
      title={startedHere ? "A gravação parou" : onComputer ? "Gravando no computador" : "Gravando em outro aparelho"}
      detail={startedHere ? "A página fechou no meio da gravação. O que foi gravado até ali está guardado." : "Termine por lá ou aqui."}
      tone={startedHere ? "warn" : "info"}
      role={startedHere ? "alert" : "status"}
      dataEl={startedHere ? "gravacao-interrompida" : "gravando-em-outro-aparelho"}
    >
      <button type="button" className="ph-bt w" data-el="terminar-gravacao" disabled={stopping} onClick={() => void stop()}>
        Terminar
      </button>
    </NoteCard>
  );
}

export function PhoneRecordingPage({ meeting, title, when, participants, personalFolders, share, openShare }: PhoneRecordingPageProps) {
  const recorder = usePhoneRecorder();
  const { autoStoppingMeetingId } = useRecorder();
  const sendsFromHere = useMeetingsOnThisPhone().has(meeting.id);
  const [onEndFolderId, setOnEndFolderId] = useState(meeting.onEndFolderId);
  const [choosing, setChoosing] = useState(false);
  useRefreshWhileWaiting();

  if (recorder.live?.meetingId === meeting.id) return <main className="ph-page" aria-hidden="true" />;

  const kept = recorder.waiting.find((recording) => recording.meetingId === meeting.id) ?? null;
  const sending = kept !== null || sendsFromHere || recorder.closed.has(meeting.id) || autoStoppingMeetingId === meeting.id;

  return (
    <>
      <NoteFrame
        meeting={meeting}
        title={title}
        when={when}
        isOwner
        canShare
        canManagePeople={false}
        sealed
        sharedBy={null}
        people={participants}
        personalFolders={personalFolders}
        share={share}
        openShare={openShare}
        menu={{ before: [], after: [{ id: "opcao-ao-terminar", icon: "users-three", label: "Quem vê ao terminar", opens: true, run: () => setChoosing(true) }] }}
      >
        {sending ? <SendingCard refused={kept?.refused ? kept : null} /> : <OpenElsewhere meeting={meeting} />}
      </NoteFrame>
      {choosing ? <OnEndSheet folders={share.folders} chosen={onEndFolderId} onChoose={(folderId) => saveOnEnd(meeting.id, folderId).then(() => setOnEndFolderId(folderId))} onClose={() => setChoosing(false)} /> : null}
    </>
  );
}
