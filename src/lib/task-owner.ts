import type { GeneratedTask } from "./notes/schema";
import { namesMatch } from "./person-names";

function firstToken(name: string): string {
  return name
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .trim()
    .split(/\s+/)[0] ?? "";
}

export function taskBelongsTo(task: Pick<GeneratedTask, "owner" | "mine">, viewerName: string, viewerIsMeetingOwner: boolean): boolean {
  if (viewerIsMeetingOwner && task.mine) return true;
  const owner = task.owner.trim();
  if (!owner) return false;
  if (namesMatch(owner, viewerName)) return true;
  return owner.split(/\s+/).length === 1 && firstToken(owner) !== "" && firstToken(owner) === firstToken(viewerName);
}
