"use client";

import Link from "next/link";
import { type ReactNode, useCallback, useState } from "react";
import { transcriptToPlainText } from "@/lib/format";
import { initialsOf } from "@/lib/faces";
import { haptic } from "@/lib/haptics";
import type { NoteParticipant } from "@/lib/meeting-participants";
import { notesToPlainText } from "@/lib/notes/schema";
import { namesMatch } from "@/lib/person-names";
import type { OpenedMeeting } from "@/lib/sealed-open";
import { APP_DOWNLOAD_HREF, askAccessHref, KEEP_APP_OPEN, KEY_WAITING_HEADING, keyWaitingDetail, lastCheckedLabel, LINK_DETAIL, LINK_HEADING, OLD_LINK_DETAIL, OLD_LINK_HEADING, SEALED_DETAIL, SEALED_HEADING, SILENT_DETAIL, SILENT_HEADING, TEAM_KEY_WAITING_DETAIL, TEAM_KEY_WAITING_HEADING } from "@/lib/sealed-view";
import { summaryNowCopy } from "@/lib/summary-progress";
import { taskBelongsTo } from "@/lib/task-owner";
import { LINK_BROWSER_HREF } from "../../BrowserGate";
import { useBrowserKeys } from "../../BrowserKeys";
import { InlineText } from "../../InlineText";
import type { ClientMeeting, ClientPersonalFolder } from "../../meeting-types";
import { useLinkState } from "../../use-link-state";
import { hasSummary, linesOf, useSealedMeeting } from "../../use-sealed-meeting";
import { usePhoneToast } from "../PhoneToast";
import { NoteCard, type TrailStep } from "./NoteCard";
import { NoteFrame } from "./NoteFrame";
import type { NoteMenuItem } from "./NoteMenu";
import { NoteEmpty, NoteSummary, NoteTextSkeleton } from "./NoteSummary";
import { NoteTabs, type NoteTabId, NOTES_TAB, SUMMARY_TAB, TASKS_TAB, TRANSCRIPT_TAB } from "./NoteTabs";
import { type NoteTask, NoteTasks, useTaskMarks } from "./NoteTasks";
import { NoteTranscript } from "./NoteTranscript";
import { sharedByLine } from "./note-copy";
import { OwnNotes } from "./OwnNotes";
import type { ShareSetup } from "./ShareSheet";

export type PhoneSealedNoteProps = {
  meeting: ClientMeeting;
  title: string;
  when: string;
  role: "owner" | "folder" | "people" | "link";
  canShare: boolean;
  openShare: boolean;
  viewer: { name: string; email: string };
  ownerEmail: string;
  participants: NoteParticipant[];
  personalFolders: ClientPersonalFolder[];
  share: ShareSetup;
  taskDoneIds: string[];
};

const WRITING_TRAIL: TrailStep[] = [
  { label: "Gravada", state: "done" },
  { label: "Enviada", state: "done" },
  { label: "Computador", state: "now" },
  { label: "Pronta", state: "next" },
];

function openedPeople(opened: OpenedMeeting | null, known: NoteParticipant[], viewer: { name: string; email: string }): NoteParticipant[] {
  const named = (opened?.participants ?? []).filter((person) => person.name.trim());
  if (named.length === 0) return known;
  const fromSealed = named.map((person): NoteParticipant => {
    const email = person.email?.toLowerCase() ?? null;
    const match = known.find((other) => (email && other.email ? other.email.toLowerCase() === email : namesMatch(other.name, person.name)));
    const isViewer = email ? email === viewer.email.toLowerCase() : namesMatch(person.name, viewer.name);
    return match ? { ...match, name: person.name, initials: initialsOf(person.name) } : { name: person.name, initials: initialsOf(person.name), photoUrl: null, isViewer, email, recorded: false, spoke: false, added: false, invited: false };
  });
  const missing = known.filter((person) => !fromSealed.some((other) => (person.email && other.email ? person.email.toLowerCase() === other.email.toLowerCase() : namesMatch(person.name, other.name))));
  return [...fromSealed, ...missing];
}

function tasksOf(opened: OpenedMeeting, viewer: { name: string }, isOwner: boolean): NoteTask[] {
  return opened.tasks.map((task) => ({ id: task.id, text: task.text, owner: task.owner ?? "", kind: null, mine: taskBelongsTo({ owner: task.owner ?? "", mine: task.mine }, viewer.name, isOwner) }));
}

function WaitingKey({ title, checkedAt, checking, onCheck, dataEl, children }: { title: string; checkedAt: string | null; checking: boolean; onCheck: () => void; dataEl: string; children: ReactNode }) {
  return (
    <NoteCard title={title} tone="warn" dataEl={dataEl}>
      <p>{children}</p>
      {checkedAt ? <p className="ph-num">{lastCheckedLabel(checkedAt)}</p> : null}
      <button type="button" className="ph-bt" disabled={checking} data-el="conferir-agora" onClick={onCheck}>
        {checking ? "Conferindo" : "Conferir agora"}
      </button>
    </NoteCard>
  );
}

function ByLink({ title, ownerEmail }: { title: string; ownerEmail: string }) {
  const toast = usePhoneToast();
  const link = useLinkState();
  if (link.kind === "reading") return null;
  if (link.kind === "old") {
    return (
      <NoteCard title={OLD_LINK_HEADING} detail={OLD_LINK_DETAIL} tone="warn" dataEl="link-antigo">
        {ownerEmail ? (
          <a className="ph-bt w" href={askAccessHref(ownerEmail, title, link.pageUrl)} data-el="pedir-acesso">
            Pedir acesso
          </a>
        ) : null}
      </NoteCard>
    );
  }
  async function copy() {
    try {
      await navigator.clipboard.writeText(window.location.href);
      haptic("tap");
      toast({ text: "Link copiado" });
    } catch {
      toast({ text: "Não consegui copiar o link." });
    }
  }
  return (
    <NoteCard title={LINK_HEADING} detail={LINK_DETAIL} tone="info" dataEl="abre-no-computador">
      <button type="button" className="ph-bt w" data-el="copiar-link" onClick={() => void copy()}>
        Copiar o link
      </button>
    </NoteCard>
  );
}

type SealedFrameProps = { props: PhoneSealedNoteProps; title: string; people: NoteParticipant[]; copyChoice?: NoteMenuItem | null; children: ReactNode };

function SealedFrame({ props, title, people, copyChoice = null, children }: SealedFrameProps) {
  return (
    <NoteFrame
      meeting={props.meeting}
      title={title}
      when={props.when}
      isOwner={props.role === "owner"}
      canShare={props.canShare}
      canManagePeople={false}
      sealed
      sharedBy={sharedByLine(props.role, props.meeting.ownerName, props.meeting.folderName)}
      people={people}
      personalFolders={props.personalFolders}
      share={props.share}
      openShare={props.openShare}
      menu={{ before: copyChoice ? [copyChoice] : [], after: [] }}
    >
      {children}
    </NoteFrame>
  );
}

export function PhoneSealedNote(props: PhoneSealedNoteProps) {
  if (props.role !== "link") return <SealedNoteByKey {...props} />;
  return (
    <SealedFrame props={props} title={props.title} people={props.participants}>
      <ByLink title={props.title} ownerEmail={props.ownerEmail} />
    </SealedFrame>
  );
}

function SealedNoteByKey(props: PhoneSealedNoteProps) {
  const { meeting, viewer } = props;
  const toast = usePhoneToast();
  const { state, reload } = useBrowserKeys();
  const isOwner = props.role === "owner";
  const writing = isOwner && meeting.state === "summarizing";
  const [openedTitle, setOpenedTitle] = useState<string | null>(null);
  const [tab, setTab] = useState<NoteTabId>("summary");
  const teamId = meeting.visibility === "folder" ? meeting.folderId : null;
  const markOpened = useCallback((title: string | null) => setOpenedTitle(title), []);
  const { opening, checkedAt, checking, check, stillWriting } = useSealedMeeting({ meetingId: meeting.id, teamId, writing, onOpened: markOpened });
  const opened = opening.kind === "open" ? opening.meeting : null;
  const marks = useTaskMarks(meeting.id, [...props.taskDoneIds, ...(opened?.tasks ?? []).filter((task) => task.done).map((task) => task.id)]);
  const title = openedTitle ?? props.title;
  const people = openedPeople(opened, props.participants, viewer);
  const lines = opened ? linesOf(opened, meeting.startedAt) : [];
  const ownerNotes = opened?.ownerNotes?.trim() ? opened.ownerNotes : null;
  const silent = meeting.state !== "recording" && opened?.silent === true;
  const failed = meeting.state === "summary-failed" && !silent;

  async function copy(text: string, done: string) {
    try {
      await navigator.clipboard.writeText(text);
      haptic("tap");
      toast({ text: done });
    } catch {
      haptic("wrong");
      toast({ text: "Não consegui copiar o texto." });
    }
  }

  function copyItem(): NoteMenuItem | null {
    if (!opened) return null;
    if (tab === "notes" && ownerNotes) return { id: "copiar", icon: "copy", label: "Copiar notas", run: () => void copy(ownerNotes, "Notas copiadas") };
    if (tab === "transcript") return lines.length > 0 ? { id: "copiar", icon: "copy", label: "Copiar transcrição", run: () => void copy(transcriptToPlainText(title, lines), "Transcrição copiada") } : null;
    if (!hasSummary(opened)) return null;
    const notes = {
      summary: opened.summary?.summary ?? "",
      sections: opened.summary?.sections ?? [],
      templateName: "",
      model: "",
      tasks: opened.tasks.map((task) => ({ id: task.id, text: task.text, owner: task.owner ?? "", kind: "explicit" as const, mine: task.mine })),
    };
    return { id: "copiar", icon: "copy", label: "Copiar resumo", run: () => void copy(notesToPlainText(title, notes), "Resumo copiado") };
  }

  function openedBody(found: OpenedMeeting) {
    const tabs = [SUMMARY_TAB, TASKS_TAB, TRANSCRIPT_TAB, ...(ownerNotes ? [NOTES_TAB] : [])];
    return (
      <>
        {found.broken.length > 0 ? <NoteCard title="Parte desta reunião não abriu" detail="O resto aparece normalmente. No app do computador ela abre inteira." tone="warn" dataEl="parte-nao-abriu" /> : null}
        <NoteTabs tabs={tabs} current={tab} onChange={setTab}>
          {tab === "summary" ? (
            stillWriting ? (
              <NoteTextSkeleton />
            ) : found.summary && hasSummary(found) ? (
              <NoteSummary summary={found.summary.summary} sections={found.summary.sections} textOf={(text) => <InlineText text={text} />} />
            ) : silent ? (
              <NoteEmpty title={SILENT_HEADING} dataEl="sem-fala">
                {SILENT_DETAIL}
              </NoteEmpty>
            ) : failed ? null : (
              <NoteEmpty title="Sem resumo" dataEl="sem-resumo">
                O resumo desta reunião ainda não saiu. Ele fica pronto quando o app do computador abrir.
              </NoteEmpty>
            )
          ) : null}
          {tab === "tasks" ? <NoteTasks tasks={tasksOf(found, viewer, isOwner)} done={marks.done} onMark={marks.mark} emptyText={hasSummary(found) || silent ? "Ninguém pediu nem assumiu nada nesta reunião." : "As tarefas aparecem junto com o resumo."} /> : null}
          {tab === "transcript" ? (
            lines.length > 0 ? (
              <NoteTranscript meetingId={meeting.id} lines={lines} people={people} resumedAt={meeting.resumedAt} />
            ) : (
              <NoteEmpty title="Sem transcrição" dataEl="sem-transcricao">
                Esta reunião não tem falas guardadas que você possa ler.
              </NoteEmpty>
            )
          ) : null}
          {tab === "notes" && ownerNotes ? <OwnNotes text={ownerNotes} /> : null}
        </NoteTabs>
      </>
    );
  }

  function body(): ReactNode {
    if (state.kind === "unlinked") {
      return (
        <NoteCard title="Ligue este celular" detail="Suas reuniões são cifradas. O seu computador passa a chave para elas abrirem aqui." tone="info" dataEl="aviso-ligar-navegador">
          <Link href={LINK_BROWSER_HREF} className="ph-bt w" data-el="ligar-este-navegador">
            Ligar
          </Link>
        </NoteCard>
      );
    }
    if (state.kind === "failed") {
      return (
        <NoteCard title="Não consegui abrir a chave deste celular" detail="Confira a internet e tente de novo." tone="bad" role="alert" dataEl="chave-nao-abriu">
          <button type="button" className="ph-bt w" onClick={reload} data-el="tentar-de-novo">
            Tentar de novo
          </button>
        </NoteCard>
      );
    }
    if (state.kind === "off") {
      return (
        <NoteCard title={SEALED_HEADING} detail={SEALED_DETAIL} tone="info" dataEl="abre-so-no-app">
          <Link href={APP_DOWNLOAD_HREF} className="ph-bt" data-el="baixar-o-app">
            Baixar o app
          </Link>
        </NoteCard>
      );
    }
    if (opened) return openedBody(opened);
    if (opening.kind === "key-waiting") {
      return writing ? null : (
        <WaitingKey title={KEY_WAITING_HEADING} checkedAt={checkedAt} checking={checking} onCheck={() => void check()} dataEl="falta-a-chave">
          {keyWaitingDetail(meeting.ownerName)}
        </WaitingKey>
      );
    }
    if (opening.kind === "team-waiting") {
      return (
        <WaitingKey title={TEAM_KEY_WAITING_HEADING} checkedAt={checkedAt} checking={checking} onCheck={() => void check()} dataEl="chave-do-time-esperando">
          {TEAM_KEY_WAITING_DETAIL}
        </WaitingKey>
      );
    }
    if (opening.kind === "locked") return <NoteCard title="Esta reunião não abre com a sua chave" detail="Ela foi cifrada para outra chave. Peça acesso a quem gravou." tone="bad" dataEl="nao-abre-com-sua-chave" />;
    if (opening.kind === "failed") {
      return (
        <NoteCard title="Não consegui abrir esta reunião" detail="Confira a internet e tente de novo. A reunião continua guardada." tone="bad" role="alert" dataEl="falha-ao-abrir">
          <button type="button" className="ph-bt w" onClick={() => void check()} disabled={checking} data-el="tentar-de-novo">
            {checking ? "Abrindo" : "Tentar de novo"}
          </button>
        </NoteCard>
      );
    }
    return (
      <div role="status" aria-label="Abrindo a reunião" data-el="abrindo-reuniao">
        <NoteTextSkeleton />
      </div>
    );
  }

  return (
    <SealedFrame props={props} title={title} people={people} copyChoice={copyItem()}>
      {writing ? <NoteCard {...summaryNowCopy(meeting.summaryProgress)} foot={KEEP_APP_OPEN} tone="info" trail={WRITING_TRAIL} dataEl="aviso-etapas-da-nota" /> : null}
      {failed ? <NoteCard title="O resumo não ficou pronto" detail="A gravação está guardada. Abra esta reunião no ZumZum do computador e tente de novo." tone="bad" role="alert" dataEl="erro-resumo" trail={WRITING_TRAIL} /> : null}
      {body()}
    </SealedFrame>
  );
}
