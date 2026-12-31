import { countLabel, peopleSummary } from "./format";
import type { MeetingListItem } from "./meetings";
import { summaryFailureCopy } from "./summary-failure";
import { summaryNowCopy, summaryProgress } from "./summary-progress";

export type MeetingChipTone = "red" | "warn" | "green" | "plain";

export type MeetingChip = { label: string; tone: MeetingChipTone };

export function viewerSharesItem(item: Pick<MeetingListItem, "ownerId" | "inCall" | "visibility">, viewerId: string): boolean {
  return item.ownerId === viewerId || (item.inCall && item.visibility === "people");
}

export function meetingChip(item: MeetingListItem): MeetingChip {
  if (item.state === "recording") return { label: "Gravando", tone: "red" };
  if (item.state === "summarizing") return { label: "Resumindo", tone: "warn" };
  if (item.state === "summary-failed") return { label: "Sem resumo", tone: "red" };
  if (item.visibility === "folder") return { label: `Time ${item.folderName ?? ""}`.trim(), tone: "green" };
  if (item.visibility === "people") return { label: "Pessoas específicas", tone: "plain" };
  if (item.visibility === "link") return { label: "Quem tem o link", tone: "plain" };
  return { label: "Só você", tone: "plain" };
}

export function meetingSubtitle(item: MeetingListItem, viewerId: string): string {
  if (item.state === "recording") return "Gravando agora";
  if (item.state === "summarizing") return summaryNowCopy(summaryProgress(item)).title;
  if (item.state === "summary-failed") {
    return summaryFailureCopy({ summaryError: item.summaryError, source: item.source, pendingChunks: null }).short;
  }
  const pieces: string[] = [];
  if (item.ownerId !== viewerId && !item.recorded) {
    pieces.push(`Compartilhada por ${item.ownerName}`);
  } else if (item.source === "audio") {
    pieces.push(item.audioSources.includes("tab") && !item.audioSources.includes("mic") ? "Gravada pelo som da aba" : "Gravada pelo microfone");
  } else {
    const people = peopleSummary(item.speakers);
    if (people) pieces.push(people);
  }
  const counts = item.sectionCounts
    .filter((section) => section.count > 1 && section.title.trim().endsWith("s"))
    .slice(0, 2)
    .map((section) => `${section.count} ${section.title.toLowerCase()}`);
  if (counts.length > 0) pieces.push(counts.join(", "));
  else if (item.hasSummary) pieces.push("resumo pronto");
  if (item.visibility === "link" && item.ownerId === viewerId) pieces.push("link aberto para a organização");
  return pieces.join(" · ");
}

export function weekSummary(items: MeetingListItem[], viewerId: string, now: Date): string {
  const weekAgo = now.getTime() - 7 * 24 * 60 * 60 * 1000;
  const recent = items.filter((item) => (item.ownerId === viewerId || item.recorded) && new Date(item.startedAt).getTime() >= weekAgo);
  if (recent.length === 0) return "Nenhuma reunião gravada esta semana.";
  const withoutSummary = recent.filter((item) => item.state === "summarizing" || item.state === "summary-failed").length;
  const recorded = `${countLabel(recent.length, "reunião gravada", "reuniões gravadas")} esta semana.`;
  if (withoutSummary === 0) return recorded;
  return `${recorded} ${withoutSummary === 1 ? "Uma ainda sem resumo." : `${withoutSummary} ainda sem resumo.`}`;
}
