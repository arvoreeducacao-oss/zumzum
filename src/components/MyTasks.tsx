"use client";

import Link from "next/link";
import { useState } from "react";
import { dayLabel } from "@/lib/format";
import type { MyTaskGroup } from "@/lib/tasks";
import { EmptyState } from "./EmptyState";
import { TasksIcon } from "./icons";
import { TaskCheck } from "./TaskList";

type Filter = "abertas" | "feitas";

export function MyTasks({ groups }: { groups: MyTaskGroup[] }) {
  const [filter, setFilter] = useState<Filter>("abertas");
  const [done, setDone] = useState<Set<string>>(() => new Set(groups.flatMap((group) => group.tasks.filter((task) => task.done).map((task) => `${group.meetingId}:${task.id}`))));
  const keyOf = (meetingId: string, taskId: string) => `${meetingId}:${taskId}`;
  const setOne = (key: string, value: boolean) =>
    setDone((current) => {
      const next = new Set(current);
      if (value) next.add(key);
      else next.delete(key);
      return next;
    });

  const total = groups.reduce((sum, group) => sum + group.tasks.length, 0);
  const finished = groups.reduce((sum, group) => sum + group.tasks.filter((task) => done.has(keyOf(group.meetingId, task.id))).length, 0);
  const visible = groups
    .map((group) => ({ ...group, tasks: group.tasks.filter((task) => done.has(keyOf(group.meetingId, task.id)) === (filter === "feitas")) }))
    .filter((group) => group.tasks.length > 0);

  if (total === 0) {
    return (
      <EmptyState icon={<TasksIcon />} title="Nenhuma tarefa com seu nome" el="tarefas-vazio">
        Quando uma reunião gerar notas, o que ficar com você aparece aqui.
      </EmptyState>
    );
  }

  return (
    <>
      <nav className="tabs" aria-label="Filtrar tarefas" style={{ marginTop: 18 }}>
        <button type="button" className={filter === "abertas" ? "tab on" : "tab"} aria-pressed={filter === "abertas"} onClick={() => setFilter("abertas")} data-el="filtro-abertas">
          Abertas ({total - finished})
        </button>
        <button type="button" className={filter === "feitas" ? "tab on" : "tab"} aria-pressed={filter === "feitas"} onClick={() => setFilter("feitas")} data-el="filtro-feitas">
          Feitas ({finished})
        </button>
      </nav>
      {visible.length === 0 ? (
        <EmptyState icon={<TasksIcon />} title={filter === "abertas" ? "Tudo feito por aqui" : "Nada feito ainda"}>
          {filter === "abertas" ? "Você não tem tarefa aberta agora." : "As tarefas que você marcar como feitas aparecem aqui."}
        </EmptyState>
      ) : (
        visible.map((group) => (
          <section key={group.meetingId} data-el="tarefas-reuniao" style={{ marginTop: 18 }}>
            <h3>
              <Link href={`/n/${group.meetingId}`}>{group.meetingTitle}</Link> <span className="muted small">{dayLabel(group.startedAt)}</span>
            </h3>
            <ul className="tasks">
              {group.tasks.map((task) => (
                <TaskCheck key={task.id} meetingId={group.meetingId} task={task} done={done.has(keyOf(group.meetingId, task.id))} mine={false} showKind onChange={(value) => setOne(keyOf(group.meetingId, task.id), value)} />
              ))}
            </ul>
          </section>
        ))
      )}
    </>
  );
}
