import type { MeetingParticipant } from "./meeting-participants";

export type MeetingAccessKind = "private" | "team" | "people" | "link";

export type MeetingAccess = { kind: MeetingAccessKind; label: string; detail: string; people: MeetingParticipant[]; peopleTotal: number };

export type TeamAccessSummary = { isPublic: boolean; memberCount: number; people: MeetingParticipant[] };

export type PeopleAccessSummary = { label: string; chosenBy: string | null; people: MeetingParticipant[] };

export function teamReach(team: TeamAccessSummary | undefined): string {
  if (!team) return "As pessoas do time veem esta nota";
  if (team.isPublic) return "Toda a organização vê esta nota";
  return team.memberCount === 1 ? "1 pessoa vê esta nota" : `${team.memberCount} pessoas veem esta nota`;
}

export function meetingAccess(visibility: string, folderName: string | null, team?: TeamAccessSummary, chosen?: PeopleAccessSummary): MeetingAccess {
  if (visibility === "people") {
    return {
      kind: "people",
      label: chosen?.label || "Pessoas específicas",
      detail: chosen?.chosenBy ? `${chosen.chosenBy} escolheu quem vê` : "Você escolheu quem vê",
      people: chosen?.people ?? [],
      peopleTotal: chosen?.people.length ?? 0,
    };
  }
  if (visibility === "folder") {
    return {
      kind: "team",
      label: `Time ${folderName ?? ""}`.trim(),
      detail: teamReach(team),
      people: team?.people ?? [],
      peopleTotal: team?.memberCount ?? 0,
    };
  }
  if (visibility === "link") return { kind: "link", label: "Quem tem o link", detail: "Abre com o login da organização", people: [], peopleTotal: 0 };
  return { kind: "private", label: "Só você", detail: "Ninguém mais vê esta nota", people: [], peopleTotal: 0 };
}
