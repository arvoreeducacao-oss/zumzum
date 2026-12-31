"use client";

import { useState } from "react";
import { joinKindOf } from "@/lib/calendar/agenda-items";
import { useAppRecords } from "../app-records";
import { WaitingTopBar } from "../note/NoteTopBar";
import type { OpeningMeeting } from "../opening";
import { usePhoneRecorder } from "../recording/PhoneRecorder";
import { CallButton, PrepDetail, PrepGuests, PrepScreen, PrepWhen, RecordLabel } from "./PrepParts";

function Unknown({ width, height = 14 }: { width: number; height?: number }) {
  return <span className="ph-sk" aria-hidden="true" style={{ width, height }} />;
}

export function PhonePrepSkeleton({ meeting }: { meeting: OpeningMeeting | null }) {
  const appRecords = useAppRecords();
  const { live } = usePhoneRecorder();
  const [now] = useState(() => new Date());
  const joinKind = meeting ? joinKindOf(meeting.joinUrl) : null;
  return (
    <PrepScreen
      dataEl="reuniao-marcada-carregando"
      waiting
      bar={<WaitingTopBar />}
      when={meeting ? <PrepWhen startsAt={meeting.startsAt} endsAt={meeting.endsAt} now={now} /> : <Unknown width={170} />}
      title={meeting ? meeting.title || "Sem título" : <Unknown width={270} height={28} />}
      details={
        <>
          {meeting?.guests ? <PrepGuests guests={meeting.guests} /> : <PrepDetail icon="users" label={<Unknown width={150} />} />}
          <PrepDetail icon="lock" label="Quem vê ao terminar" value={<Unknown width={56} />} />
          <PrepDetail icon="folder" label="Pasta" value={<Unknown width={56} />} />
        </>
      }
      appRecords={appRecords}
      notes={<h2>Suas notas</h2>}
      foot={
        <>
          {meeting && joinKind ? (
            <CallButton joinUrl={meeting.joinUrl} joinKind={joinKind} />
          ) : (
            <span className="ph-bt ph-glass">
              <Unknown width={136} height={16} />
            </span>
          )}
          {live === null ? (
            <span className="ph-bt y" aria-hidden="true">
              <RecordLabel />
            </span>
          ) : null}
        </>
      }
    />
  );
}
