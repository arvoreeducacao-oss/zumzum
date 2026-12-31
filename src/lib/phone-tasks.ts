import type { TaskKind } from "./notes/schema";
import type { SealedPreview } from "./sealed-open";
import { taskBelongsTo } from "./task-owner";

export type PhoneTask = { id: string; text: string; kind: TaskKind | null; done: boolean };
export type PhoneTaskGroup = { meetingId: string; title: string; startedAt: string; day: string; tasks: PhoneTask[] };
export type SealedTaskSource = { meetingId: string; title: string; startedAt: string; day: string; owned: boolean; doneTaskIds: string[] };

export function sealedTaskGroup(source: SealedTaskSource, preview: SealedPreview, viewerName: string): PhoneTaskGroup | null {
  const done = new Set(source.doneTaskIds);
  const tasks = preview.tasks
    .filter((task) => taskBelongsTo({ owner: task.owner ?? "", mine: task.mine }, viewerName, source.owned))
    .map((task) => ({ id: task.id, text: task.text, kind: null, done: task.done || done.has(task.id) }));
  if (tasks.length === 0) return null;
  return { meetingId: source.meetingId, title: preview.title ?? source.title, startedAt: source.startedAt, day: source.day, tasks };
}

export function latestFirst(groups: PhoneTaskGroup[]): PhoneTaskGroup[] {
  return [...groups].sort((left, right) => right.startedAt.localeCompare(left.startedAt));
}

export function taskKey(meetingId: string, taskId: string): string {
  return `${meetingId}:${taskId}`;
}
