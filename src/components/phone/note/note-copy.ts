import { countLabel } from "@/lib/format";

export function stoppedAlone(endedReason: string | null, inactivityMinutes: number | null): string | null {
  if (endedReason === "too-long") return "A gravação parou sozinha em 3 horas, o limite do ZumZum";
  if (endedReason !== "inactivity") return null;
  if (!inactivityMinutes || inactivityMinutes <= 0) return "A gravação parou sozinha depois de um tempo sem som";
  return `A gravação parou sozinha depois de ${countLabel(inactivityMinutes, "minuto", "minutos")} sem som`;
}

export function sharedByLine(role: "owner" | "folder" | "people" | "link", ownerName: string, folderName: string | null): string | null {
  if (role === "folder") return `${ownerName} compartilhou com o time ${folderName ?? ""}`.trim();
  if (role === "people") return `${ownerName} compartilhou com você`;
  if (role === "link") return `${ownerName} compartilhou por link`;
  return null;
}
