"use client";

import Link from "next/link";
import { useEffect, useMemo, useRef, useState } from "react";
import { errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import { latestFirst, type PhoneTask, type PhoneTaskGroup, sealedTaskGroup, type SealedTaskSource, taskKey } from "@/lib/phone-tasks";
import { useBrowserKeys } from "../../BrowserKeys";
import { InlineText } from "../../InlineText";
import { KeyLine } from "../KeyLine";
import { PhoneBack } from "../note/NoteTopBar";
import { OfflineLine } from "../OfflineLine";
import { PhoneIcon } from "../PhoneIcon";
import { usePhoneToast } from "../PhoneToast";
import { useSealedPreviews } from "../SealedPreviews";
import { useFreshOnReturn } from "../use-back";
import { useTaskSaves } from "../use-task-saves";

const LEAVES_AFTER_MS = 900;
const KIND_LABELS = { explicit: "Pedida", inferred: "Inferida" } as const;
const KIND_HINT = "Pedida é a que alguém pediu ou assumiu em voz alta. Inferida é a que o ZumZum deduziu da conversa.";

type Filter = "open" | "done";
const FILTERS: { id: Filter; label: string; empty: { title: string; text: string } }[] = [
  { id: "open", label: "Abertas", empty: { title: "Tudo feito por aqui", text: "Você não tem tarefa aberta agora." } },
  { id: "done", label: "Feitas", empty: { title: "Nada feito ainda", text: "As tarefas que você marcar como feitas aparecem aqui." } },
];

function useMyTasks(groups: PhoneTaskGroup[], sealed: SealedTaskSource[], viewerName: string) {
  const { state } = useBrowserKeys();
  const ids = useMemo(() => sealed.map((source) => source.meetingId), [sealed]);
  const { previews, retry } = useSealedPreviews(ids, state.kind === "linked");
  const all = useMemo(() => {
    const opened = sealed.map((source) => {
      const preview = previews.get(source.meetingId);
      return preview?.state === "open" ? sealedTaskGroup(source, preview.preview, viewerName) : null;
    });
    return latestFirst([...groups, ...opened.filter((group) => group !== null)]);
  }, [groups, sealed, previews, viewerName]);
  const states = state.kind === "linked" ? [...previews.values()].map((preview) => preview.state) : [];
  return { all, retry, opening: (sealed.length > 0 && state.kind === "checking") || states.includes("opening"), failed: states.includes("failed") };
}

function useMarks(all: PhoneTaskGroup[]) {
  const toast = usePhoneToast();
  const { changed, save } = useTaskSaves();
  const [leaving, setLeaving] = useState<ReadonlySet<string>>(() => new Set());
  const timersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  useEffect(() => {
    const timers = timersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
    };
  }, []);

  const done = new Set(all.flatMap((group) => group.tasks.filter((task) => task.done).map((task) => taskKey(group.meetingId, task.id))));
  for (const [key, value] of changed) {
    if (value) done.add(key);
    else done.delete(key);
  }

  const stay = (key: string, stays: boolean) =>
    setLeaving((current) => {
      const next = new Set(current);
      if (stays) next.add(key);
      else next.delete(key);
      return next;
    });

  async function mark(meetingId: string, taskId: string, value: boolean, undoes = false) {
    const key = taskKey(meetingId, taskId);
    clearTimeout(timersRef.current.get(key));
    haptic(value ? "done" : "tap");
    if (undoes) stay(key, false);
    else {
      stay(key, true);
      timersRef.current.set(
        key,
        setTimeout(() => stay(key, false), LEAVES_AFTER_MS),
      );
    }
    try {
      const outcome = await save(meetingId, taskId, value);
      if (outcome === "saved" && !undoes) toast({ text: value ? "Marcada como feita" : "De volta às abertas", action: { label: "Desfazer", run: () => void mark(meetingId, taskId, !value, true) } });
    } catch (caught) {
      stay(key, false);
      haptic("wrong");
      toast({ text: errorMessage(caught) });
    }
  }
  return { done, leaving, mark };
}

function TaskRow({ task, done, onMark }: { task: PhoneTask; done: boolean; onMark: (value: boolean) => void }) {
  return (
    <li data-el="tarefa">
      <label className={done ? "ph-task done" : "ph-task"}>
        <input type="checkbox" className="sr-only" checked={done} onChange={(event) => onMark(event.target.checked)} />
        <i aria-hidden="true">{done ? <PhoneIcon name="check" size={15} /> : null}</i>
        <span className="ph-grow">
          <span className="t">
            <InlineText text={task.text} />
          </span>
          {task.kind ? <small>{KIND_LABELS[task.kind]}</small> : null}
        </span>
      </label>
    </li>
  );
}

export function TasksScreen({ groups, sealed, viewerName }: { groups: PhoneTaskGroup[]; sealed: SealedTaskSource[]; viewerName: string }) {
  useFreshOnReturn();
  const toast = usePhoneToast();
  const [filter, setFilter] = useState<Filter>("open");
  const { all, retry, opening, failed } = useMyTasks(groups, sealed, viewerName);
  const { done, leaving, mark } = useMarks(all);
  const isDone = (group: PhoneTaskGroup, task: PhoneTask) => done.has(taskKey(group.meetingId, task.id));
  const total = all.reduce((sum, group) => sum + group.tasks.length, 0);
  const finished = all.reduce((sum, group) => sum + group.tasks.filter((task) => isDone(group, task)).length, 0);
  const counts: Record<Filter, number> = { open: total - finished, done: finished };
  const shown = all
    .map((group) => ({ ...group, tasks: group.tasks.filter((task) => isDone(group, task) === (filter === "done") || leaving.has(taskKey(group.meetingId, task.id))) }))
    .filter((group) => group.tasks.length > 0);
  const empty = total === 0 ? { title: "Nenhuma tarefa com seu nome", text: "Quando uma reunião gerar notas, o que ficar com você aparece aqui." } : FILTERS.find((option) => option.id === filter)?.empty;

  return (
    <main className="ph-page reading ph-push" data-el="suas-tarefas">
      <header className="ph-nav">
        <PhoneBack href="/configuracoes" label="Voltar" />
      </header>
      <div className="ph-head titled">
        <h1>
          Suas tarefas
          <button type="button" className="ph-hit" aria-label="Sobre as tarefas" onClick={() => toast({ text: `São as dos últimos 90 dias. ${KIND_HINT}` })}>
            <PhoneIcon name="question" size={20} />
          </button>
        </h1>
      </div>
      <div className="ph-tabs" role="group" aria-label="Filtrar tarefas">
        {FILTERS.map((option) => (
          <button key={option.id} type="button" className={option.id === filter ? "on" : undefined} aria-pressed={option.id === filter} data-el={`filtro-${option.id}`} onClick={() => setFilter(option.id)}>
            <span>
              {option.label}
              <i className="ph-num">{counts[option.id]}</i>
            </span>
          </button>
        ))}
      </div>
      <OfflineLine />
      {shown.map((group) => (
        <section key={group.meetingId} data-el="tarefas-reuniao">
          <h2 className="ph-group from">
            <Link href={`/n/${group.meetingId}`} className="ph-cut">
              {group.title}
            </Link>
            <i>{group.day}</i>
          </h2>
          <ul>
            {group.tasks.map((task) => (
              <TaskRow key={task.id} task={task} done={isDone(group, task)} onMark={(value) => void mark(group.meetingId, task.id, value)} />
            ))}
          </ul>
        </section>
      ))}
      {opening ? (
        <p className="ph-opening" role="status" data-el="abrindo-cifradas">
          Abrindo as reuniões cifradas
        </p>
      ) : null}
      {failed ? (
        <p className="ph-opening" role="alert" data-el="cifradas-falharam">
          Não abri algumas reuniões cifradas.
          <button type="button" className="ph-again" data-el="abrir-de-novo" onClick={retry}>
            Tentar de novo
          </button>
        </p>
      ) : null}
      {shown.length === 0 && !opening && !failed && empty ? (
        <div className="ph-none" data-el="tarefas-vazio">
          <h2>{empty.title}</h2>
          <p>{empty.text}</p>
        </div>
      ) : null}
      <KeyLine needsKey={sealed.length > 0} />
    </main>
  );
}
