"use client";

import type { UpcomingMeeting } from "@/lib/agenda-reminder";
import { clockTime } from "@/lib/format";
import { useRecorder } from "./RecorderProvider";
import { useMeetingReminder } from "./use-meeting-reminder";

const JOIN_LABELS: Record<UpcomingMeeting["joinKind"], string> = { meet: "Entrar no Meet", zoom: "Entrar no Zoom", teams: "Entrar no Teams" };

export function MeetingReminder() {
  const recorder = useRecorder();
  const { current, dismiss } = useMeetingReminder();

  if (!current) return null;
  const recording = recorder.activeMeetingId !== null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-el="lembrete-agenda"
      className="cardx"
      style={{ position: "fixed", right: 16, bottom: 84, zIndex: 40, width: "min(360px, calc(100vw - 32px))", boxShadow: "0 12px 32px rgba(0,0,0,.18)", background: "var(--paper)" }}
    >
      <b>Já vai começar</b>
      <p style={{ marginTop: 4 }}>{current.title}</p>
      <p className="muted small">Às {clockTime(current.startsAt)}</p>
      <div className="row" style={{ marginTop: 12, gap: 8, flexWrap: "wrap" }}>
        <button
          type="button"
          className="btn primary sm"
          data-el="lembrete-gravar"
          disabled={recording}
          onClick={() => {
            dismiss();
            recorder.openNewRecording({ title: current.title, calendarEventId: current.id });
          }}
        >
          {recording ? "Já está gravando" : "Gravar"}
        </button>
        <a href={current.joinUrl} target="_blank" rel="noopener noreferrer" className="btn sm" data-el="lembrete-entrar">
          {JOIN_LABELS[current.joinKind]}
        </a>
        <button type="button" className="btn ghost sm" data-el="lembrete-fechar" onClick={dismiss}>
          Fechar
        </button>
      </div>
    </div>
  );
}
