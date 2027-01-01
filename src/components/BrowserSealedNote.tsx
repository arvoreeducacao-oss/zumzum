"use client";

import { type ReactNode, useState } from "react";
import type { OpenedMeeting } from "@/lib/sealed-open";
import { KEEP_APP_OPEN, KEY_WAITING_HEADING, keyWaitingDetail, lastCheckedLabel, SILENT_DETAIL, SILENT_HEADING, TEAM_KEY_WAITING_DETAIL, TEAM_KEY_WAITING_HEADING } from "@/lib/sealed-view";
import type { ProgressStep } from "@/lib/summary-progress";
import { useBrowserKeys } from "./BrowserKeys";
import { EmptyState } from "./EmptyState";
import { FormattedNotes } from "./FormattedNotes";
import { LockIcon, MicIcon, WarningIcon } from "./icons";
import { InlineText } from "./InlineText";
import { SkeletonLines } from "./Skeleton";
import { SummaryProgressNotice } from "./SummaryProgress";
import { TranscriptLines } from "./TranscriptLines";
import { hasSummary, linesOf, useSealedMeeting } from "./use-sealed-meeting";

type View = "summary" | "transcript" | "notes";

function SummaryView({ meeting, ended }: { meeting: OpenedMeeting; ended: boolean }) {
  const sections = meeting.summary?.sections.filter((section) => section.items.length > 0) ?? [];
  if (!hasSummary(meeting) && ended && meeting.silent) {
    return (
      <EmptyState icon={<MicIcon size={20} />} title={SILENT_HEADING} el="sem-fala">
        {SILENT_DETAIL}
      </EmptyState>
    );
  }
  if (!hasSummary(meeting)) {
    return (
      <EmptyState icon={<LockIcon size={20} />} title="Sem resumo" el="sem-resumo">
        O resumo desta reunião ainda não saiu. Ele fica pronto quando o app do computador abrir.
      </EmptyState>
    );
  }
  return (
    <div className="summary" data-el="nota-gerada">
      {meeting.summary?.summary ? (
        <p className="summary-lede" data-el="uma-linha">
          <InlineText text={meeting.summary.summary} />
        </p>
      ) : null}
      {sections.map((section, sectionIndex) => (
        <section key={`${sectionIndex}-${section.title}`}>
          <h3>{section.title}</h3>
          <ul>
            {section.items.map((item, index) => (
              <li key={index}>
                <InlineText text={item.text} />
              </li>
            ))}
          </ul>
        </section>
      ))}
      {meeting.tasks.length > 0 ? (
        <section data-el="tarefas">
          <h3>Tarefas</h3>
          <ul className="sealed-tasks">
            {meeting.tasks.map((task) => (
              <li key={task.id}>
                <span>
                  <InlineText text={task.text} />
                </span>
                {task.owner ? <span className="chip">{task.owner}</span> : null}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </div>
  );
}

function OpenedBody({ meeting, startedAt, resumedAt, ended, writing }: { meeting: OpenedMeeting; startedAt: string; resumedAt?: string[]; ended: boolean; writing: boolean }) {
  const [view, setView] = useState<View>("summary");
  const hasNotes = Boolean(meeting.ownerNotes?.trim());
  const lines = linesOf(meeting, startedAt);
  const tabs: { id: View; label: string }[] = [
    ...(hasNotes ? [{ id: "notes" as const, label: "Notas" }] : []),
    { id: "summary", label: "Resumo" },
    { id: "transcript", label: "Transcrição" },
  ];
  return (
    <>
      {meeting.broken.length > 0 ? (
        <div className="notice" role="status" data-el="parte-nao-abriu">
          <span className="notice-text">
            <b>Parte desta reunião não abriu</b>
            <span>O resto aparece normalmente. No app do computador ela abre inteira.</span>
          </span>
        </div>
      ) : null}
      <div className="note-ctl" data-el="abas">
        <div className="segmented" role="tablist" aria-label="O que a nota mostra">
          {tabs.map((tab) => (
            <button
              key={tab.id}
              type="button"
              role="tab"
              id={`ver-${tab.id}`}
              aria-selected={view === tab.id}
              aria-controls="conteudo-da-nota"
              className={view === tab.id ? "on" : undefined}
              onClick={() => setView(tab.id)}
            >
              {tab.label}
            </button>
          ))}
        </div>
      </div>
      <div id="conteudo-da-nota" role="tabpanel" aria-labelledby={`ver-${view}`}>
        {view === "summary" ? writing ? <SkeletonLines rows={4} /> : <SummaryView meeting={meeting} ended={ended} /> : null}
        {view === "transcript" ? (
          lines.length > 0 ? (
            <div className="said-list sealed-transcript" data-el="transcricao">
              <TranscriptLines lines={lines} grouped resumedAt={resumedAt} />
            </div>
          ) : (
            <EmptyState icon={<LockIcon size={20} />} title="Sem transcrição" el="sem-transcricao">
              Esta reunião não tem falas guardadas que você possa ler.
            </EmptyState>
          )
        ) : null}
        {view === "notes" && meeting.ownerNotes ? (
          <div className="own-notes" data-el="suas-notas">
            <FormattedNotes text={meeting.ownerNotes} />
          </div>
        ) : null}
      </div>
    </>
  );
}

function WaitingForKey({ title, checkedAt, checking, onCheck, el, children }: { title: string; checkedAt: string | null; checking: boolean; onCheck: () => void; el: string; children: ReactNode }) {
  return (
    <EmptyState
      icon={<LockIcon size={20} />}
      title={title}
      el={el}
      action={
        <span className="waiting-check">
          <button type="button" className="btn" onClick={onCheck} aria-disabled={checking} data-el="conferir-agora">
            {checking ? "Conferindo…" : "Conferir agora"}
          </button>
          {checkedAt ? (
            <span className="status-dot wait" data-el="ultima-conferida">
              {lastCheckedLabel(checkedAt)}
            </span>
          ) : null}
        </span>
      }
    >
      {children}
    </EmptyState>
  );
}

export function OpeningHere() {
  const { place } = useBrowserKeys();
  return (
    <p className="status-dot wait" role="status" aria-busy="true" data-el="abrindo-reuniao" style={{ marginTop: 20 }}>
      Abrindo a reunião neste {place}
    </p>
  );
}

type BrowserSealedNoteProps = {
  meetingId: string;
  startedAt: string;
  resumedAt?: string[];
  ownerName: string;
  teamId: string | null;
  ended: boolean;
  writing: boolean;
  progress: ProgressStep[] | null;
  onOpened: (title: string | null) => void;
};

export function BrowserSealedNote({ meetingId, startedAt, resumedAt, ownerName, teamId, ended, writing, progress, onOpened }: BrowserSealedNoteProps) {
  const { opening, checkedAt, checking, check, stillWriting } = useSealedMeeting({ meetingId, teamId, writing, onOpened });

  if (opening.kind === "open") {
    return (
      <>
        {stillWriting ? (
          <div className="note-notices">
            <SummaryProgressNotice progress={progress} foot={KEEP_APP_OPEN} />
          </div>
        ) : null}
        <OpenedBody meeting={opening.meeting} startedAt={startedAt} resumedAt={resumedAt} ended={ended} writing={stillWriting} />
      </>
    );
  }
  if (opening.kind === "key-waiting") {
    return (
      <WaitingForKey title={KEY_WAITING_HEADING} checkedAt={checkedAt} checking={checking} onCheck={() => void check()} el="falta-a-chave">
        {keyWaitingDetail(ownerName)}
      </WaitingForKey>
    );
  }
  if (opening.kind === "team-waiting") {
    return (
      <WaitingForKey title={TEAM_KEY_WAITING_HEADING} checkedAt={checkedAt} checking={checking} onCheck={() => void check()} el="chave-do-time-esperando">
        {TEAM_KEY_WAITING_DETAIL}
      </WaitingForKey>
    );
  }
  if (opening.kind === "locked") {
    return (
      <EmptyState icon={<LockIcon size={20} />} title="Esta reunião não abre com a sua chave" el="nao-abre-com-sua-chave">
        Ela foi cifrada para outra chave. Peça acesso a quem gravou.
      </EmptyState>
    );
  }
  if (opening.kind === "failed") {
    return (
      <EmptyState
        icon={<WarningIcon />}
        title="Não consegui abrir esta reunião"
        el="falha-ao-abrir"
        action={
          <button type="button" className="btn" onClick={() => void check()} aria-disabled={checking} data-el="tentar-de-novo">
            {checking ? "Abrindo…" : "Tentar de novo"}
          </button>
        }
      >
        Confira a internet e tente de novo. A reunião continua guardada.
      </EmptyState>
    );
  }
  return <OpeningHere />;
}
