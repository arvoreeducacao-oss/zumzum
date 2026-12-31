import type { MeetingParticipant } from "./meeting-participants";

export type FacePerson = { initials: string; photoUrl: string | null; tone: string };

export type Face = { people: FacePerson[]; rest: number };

const FACE_TONES = ["c1", "c2", "c3", "c4"] as const;
const FACE_LIMIT = 4;
const NAMED_LIMIT = 3;

export function initialsOf(name: string): string {
  const words = name.trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return "?";
  const first = words[0]?.charAt(0) ?? "";
  const last = words.length > 1 ? (words[words.length - 1]?.charAt(0) ?? "") : "";
  return (first + last).toUpperCase();
}

export function participantNames(names: string[]): string {
  if (names.length <= 1) return names[0] ?? "";
  if (names.length <= NAMED_LIMIT) return `${names.slice(0, -1).join(", ")} e ${names[names.length - 1]}`;
  return `${names.slice(0, NAMED_LIMIT).join(", ")} e mais ${names.length - NAMED_LIMIT}`;
}

export function withoutViewer<Person extends { isViewer: boolean }>(people: Person[]): Person[] {
  return people.filter((person) => !person.isViewer);
}

export function toneOf(name: string): string {
  let hash = 0;
  for (const char of name) hash = (hash * 31 + (char.codePointAt(0) ?? 0)) >>> 0;
  return FACE_TONES[hash % FACE_TONES.length] ?? "c1";
}

export function visiblePeople(people: MeetingParticipant[], total: number = people.length): { shown: MeetingParticipant[]; rest: number } {
  if (total <= FACE_LIMIT && people.length <= FACE_LIMIT) return { shown: people.slice(0, total), rest: 0 };
  const shown = people.slice(0, FACE_LIMIT - 1);
  return { shown, rest: Math.max(total, people.length) - shown.length };
}

export function faceOf(people: MeetingParticipant[], total?: number): Face {
  const { shown, rest } = visiblePeople(people, total);
  return {
    people: shown.map((person) => ({ initials: person.initials, photoUrl: person.photoUrl, tone: person.isViewer ? "me" : toneOf(person.name) })),
    rest,
  };
}
