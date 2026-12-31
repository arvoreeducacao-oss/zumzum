"use client";

import { useState } from "react";
import { api, errorMessage } from "@/lib/client-api";
import type { GeneratedTask, TaskKind } from "@/lib/notes/schema";
import { InlineText } from "./InlineText";

type Props = { meetingId: string; tasks: GeneratedTask[]; doneIds: string[]; mineIds: string[]; showGroups?: boolean };

const GROUPS: { kind: TaskKind; title: string; hint: string }[] = [
  { kind: "explicit", title: "Pedidas na reunião", hint: "Alguém pediu ou assumiu em voz alta." },
  { kind: "inferred", title: "Inferidas", hint: "O ZumZum deduziu da conversa. Confira antes de cobrar." },
];

export function TaskCheck({ meetingId, task, done, mine, showKind = false, onChange }: { meetingId: string; task: GeneratedTask; done: boolean; mine: boolean; showKind?: boolean; onChange: (done: boolean) => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function toggle() {
    const next = !done;
    onChange(next);
    setBusy(true);
    setError(null);
    try {
      await api(`/api/meetings/${meetingId}/tasks/${task.id}`, { method: "PUT", body: { done: next } });
    } catch (caught) {
      onChange(!next);
      setError(errorMessage(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <li className={done ? "task done" : "task"} data-el="tarefa">
      <label className="check-row" style={{ alignItems: "flex-start" }}>
        <input type="checkbox" checked={done} disabled={busy} onChange={() => void toggle()} style={{ marginTop: 4 }} />
        <span>
          <InlineText text={task.text} />
          {task.owner ? <span className="muted small"> · {task.owner}</span> : null}
          {mine ? <span className="chip g" style={{ marginLeft: 6 }}>sua</span> : null}
          {showKind && task.kind === "inferred" ? <span className="chip w" style={{ marginLeft: 6 }}>inferida</span> : null}
          {error ? (
            <span className="small" role="alert" style={{ display: "block", color: "var(--rec)" }}>
              {error}
            </span>
          ) : null}
        </span>
      </label>
    </li>
  );
}

export function TaskList({ meetingId, tasks, doneIds, mineIds, showGroups = true }: Props) {
  const [done, setDone] = useState<Set<string>>(() => new Set(doneIds));
  const mine = new Set(mineIds);
  if (tasks.length === 0) return null;

  const setOne = (taskId: string, value: boolean) =>
    setDone((current) => {
      const next = new Set(current);
      if (value) next.add(taskId);
      else next.delete(taskId);
      return next;
    });

  return (
    <section data-el="tarefas">
      <h3>Tarefas</h3>
      {GROUPS.map((group) => {
        const items = tasks.filter((task) => task.kind === group.kind);
        if (items.length === 0) return null;
        return (
          <div key={group.kind} data-el={`tarefas-${group.kind}`} style={{ marginTop: 8 }}>
            {showGroups ? (
              <p className="small">
                <b>{group.title}</b> <span className="muted">{group.hint}</span>
              </p>
            ) : null}
            <ul className="tasks">
              {items.map((task) => (
                <TaskCheck key={task.id} meetingId={meetingId} task={task} done={done.has(task.id)} mine={mine.has(task.id)} onChange={(value) => setOne(task.id, value)} />
              ))}
            </ul>
          </div>
        );
      })}
      <p className="muted small" style={{ marginTop: 6 }}>
        Marcar como feita vale só para você.
      </p>
    </section>
  );
}
