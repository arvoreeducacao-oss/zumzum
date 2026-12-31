import { initialsOf } from "./faces";
import type { MeetingAccessKind } from "./meeting-access";
import { namesMatch } from "./person-names";
import type { SealedPreview } from "./sealed-open";
import { taskBelongsTo } from "./task-owner";

export type PhonePerson = { name: string; initials: string; photoUrl: string | null; isViewer: boolean };
export type PhoneRowStatus = { kind: "recording" | "waiting" | "writing" | "failed" | "sending" | "locked"; tone: "rec" | "warn" | "info" | "bad" | "off"; text: string };

export type PhoneRow = {
  id: string;
  title: string;
  sealed: boolean;
  day: { key: string; label: string };
  time: string;
  shortDay: string;
  duration: string;
  people: PhonePerson[];
  status: PhoneRowStatus | null;
  summary: string;
  openTasks: number;
  doneTaskIds: string[];
  isOwner: boolean;
  isMine: boolean;
  canShare: boolean;
  audience: { kind: MeetingAccessKind; label: string };
};

export type RowHit = { query: string; snippet: string; speaker: string };

export type PhoneRowGroup = { key: string; label: string; rows: PhoneRow[] };

export const ON_THIS_PHONE = "phone";
export const ON_THIS_PHONE_LABEL = "Neste celular";

const NAMED_PEOPLE = 2;

export function opensOnlyWithKey(row: PhoneRow): boolean {
  return row.sealed && row.status === null;
}

export function peopleLine(people: PhonePerson[]): string {
  const others = people.filter((person) => !person.isViewer).map((person) => person.name.trim().split(/\s+/)[0] ?? person.name);
  if (others.length <= 1) return others[0] ?? "";
  if (others.length <= NAMED_PEOPLE) return others.join(" e ");
  return `${others.slice(0, NAMED_PEOPLE).join(", ")} e mais ${others.length - NAMED_PEOPLE}`;
}

export function summaryLine(summary: string): string {
  const text = summary.replace(/\s+/g, " ").trim();
  const sentence = /^.+?[.!?](?=\s|$)/.exec(text)?.[0] ?? text;
  return sentence.replace(/\.$/, "");
}

export function taskCountLabel(count: number): string {
  return count === 1 ? "1 tarefa" : `${count} tarefas`;
}

function sealedPeople(preview: SealedPreview, known: PhonePerson[], viewer: { name: string; email: string }): PhonePerson[] {
  const named = preview.participants
    .filter((person) => person.name.trim())
    .map((person) => {
      const photo = known.find((other) => namesMatch(other.name, person.name))?.photoUrl ?? null;
      const isViewer = person.email ? person.email.toLowerCase() === viewer.email.toLowerCase() : namesMatch(person.name, viewer.name);
      return { name: person.name, initials: initialsOf(person.name), photoUrl: photo, isViewer };
    });
  const others = named.filter((person) => !person.isViewer);
  if (others.length > 0) return others;
  return known;
}

export function openedRow(row: PhoneRow, preview: SealedPreview, viewer: { name: string; email: string }): PhoneRow {
  const done = new Set(row.doneTaskIds);
  return {
    ...row,
    title: preview.title ?? row.title,
    people: sealedPeople(preview, row.people, viewer),
    summary: preview.summary?.summary ?? "",
    openTasks: preview.tasks.filter((task) => !task.done && !done.has(task.id) && taskBelongsTo({ owner: task.owner ?? "", mine: task.mine }, viewer.name, row.isOwner)).length,
  };
}

export function groupRows(rows: PhoneRow[], onThisPhone: ReadonlySet<string>): PhoneRowGroup[] {
  const groups: PhoneRowGroup[] = [];
  const kept = rows.filter((row) => onThisPhone.has(row.id));
  if (kept.length > 0) groups.push({ key: ON_THIS_PHONE, label: ON_THIS_PHONE_LABEL, rows: kept });
  for (const row of rows) {
    if (onThisPhone.has(row.id)) continue;
    const last = groups[groups.length - 1];
    if (last?.key === row.day.key) last.rows.push(row);
    else groups.push({ key: row.day.key, label: row.day.label, rows: [row] });
  }
  return groups;
}
