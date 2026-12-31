"use client";

import { errorMessage } from "@/lib/client-api";
import { haptic } from "@/lib/haptics";
import type { TaskKind } from "@/lib/notes/schema";
import { taskKey } from "@/lib/phone-tasks";
import { InlineText } from "../../InlineText";
import { PhoneIcon } from "../PhoneIcon";
import { usePhoneToast } from "../PhoneToast";
import { useTaskSaves } from "../use-task-saves";
import { NoteEmpty } from "./NoteSummary";

export type NoteTask = { id: string; text: string; owner: string; kind: TaskKind | null; mine: boolean };

const DONE_IS_YOURS = "Marcar como feita vale só para você.";
const GROUPS: { kind: TaskKind | null; title: string; hint: string }[] = [
  { kind: "explicit", title: "Pedidas", hint: `Alguém pediu ou assumiu em voz alta. ${DONE_IS_YOURS}` },
  { kind: "inferred", title: "Inferidas", hint: `O ZumZum deduziu da conversa. Confira antes de cobrar. ${DONE_IS_YOURS}` },
  { kind: null, title: "Desta reunião", hint: DONE_IS_YOURS },
];

function ownerLabel(task: NoteTask): string {
  const owner = task.owner.trim();
  if (!owner) return task.mine ? "Você" : "Sem dono";
  return task.mine ? `${owner}, você` : owner;
}

export function useTaskMarks(meetingId: string, doneIds: string[]) {
  const toast = usePhoneToast();
  const { changed, save } = useTaskSaves();
  const done = new Set(doneIds);
  for (const [key, value] of changed) {
    const taskId = key.slice(taskKey(meetingId, "").length);
    if (value) done.add(taskId);
    else done.delete(taskId);
  }
  async function mark(taskId: string, value: boolean) {
    haptic("tap");
    try {
      await save(meetingId, taskId, value);
    } catch (caught) {
      haptic("wrong");
      toast({ text: errorMessage(caught) });
    }
  }
  return { done, mark };
}

type NoteTasksProps = { tasks: NoteTask[]; done: ReadonlySet<string>; onMark: (taskId: string, value: boolean) => Promise<void>; emptyText: string };

export function NoteTasks({ tasks, done, onMark, emptyText }: NoteTasksProps) {
  const toast = usePhoneToast();
  if (tasks.length === 0) {
    return (
      <NoteEmpty title="Nenhuma tarefa" dataEl="sem-tarefas">
        {emptyText}
      </NoteEmpty>
    );
  }
  return (
    <div data-el="tarefas">
      {GROUPS.map((group) => {
        const items = tasks.filter((task) => task.kind === group.kind);
        if (items.length === 0) return null;
        return (
          <section key={group.title} data-el={`tarefas-${group.kind ?? "todas"}`}>
            <h2 className="ph-group">
              {group.title}
              <button type="button" className="ph-hit" aria-label={`Sobre ${group.title.toLowerCase()}`} onClick={() => toast({ text: group.hint })}>
                <PhoneIcon name="question" size={18} />
              </button>
            </h2>
            <ul>
              {items.map((task) => {
                const isDone = done.has(task.id);
                return (
                  <li key={task.id} data-el="tarefa">
                    <label className={isDone ? "ph-task done" : "ph-task"}>
                      <input type="checkbox" className="sr-only" checked={isDone} onChange={(event) => void onMark(task.id, event.target.checked)} />
                      <i aria-hidden="true">{isDone ? <PhoneIcon name="check" size={15} /> : null}</i>
                      <span className="ph-grow">
                        <span className="t">
                          <InlineText text={task.text} />
                        </span>
                        <small>{ownerLabel(task)}</small>
                      </span>
                    </label>
                  </li>
                );
              })}
            </ul>
          </section>
        );
      })}
    </div>
  );
}
