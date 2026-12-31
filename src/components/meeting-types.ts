import type { GeneratedNotes } from "@/lib/notes/schema";
import type { ProgressStep } from "@/lib/summary-progress";

export type ClientMeeting = {
  id: string;
  title: string;
  state: "recording" | "summarizing" | "ready" | "summary-failed";
  summaryError: string | null;
  source: "captions" | "audio" | "app" | "granola";
  audioSources: ("mic" | "tab")[];
  visibility: "private" | "folder" | "link" | "people";
  folderId: string | null;
  folderName: string | null;
  onEndFolderId: string | null;
  templateId: string | null;
  ownerName: string;
  startedAt: string;
  seconds: number;
  endedReason: string | null;
  summaryProgress: ProgressStep[] | null;
  captionsOffAt: string | null;
  inTrash: boolean;
  resumedAt?: string[];
  sharePeople?: ClientSharePerson[];
};

export type ClientSharePerson = { email: string; name: string; avatarUrl: string | null; canRemove?: boolean };

export type ClientAccess = {
  role: "owner" | "folder" | "people" | "link";
  canReadTranscript: boolean;
  canEdit: boolean;
  canShare: boolean;
};

export type ClientLine = { key: string; at: string; source: string; speaker: string; text: string; updatedAt: string };

export type ClientFolder = { id: string; name: string; color: string; memberCount: number; isPublic: boolean };

export type ClientPersonalFolder = { id: string; name: string; meetingCount: number; holdsMeeting: boolean };

export type ClientTemplateOption = { id: string; name: string };

export type ClientNote = { myNotes: string; generated: GeneratedNotes | null };

export function sourceLabel(meeting: Pick<ClientMeeting, "source" | "audioSources">): string {
  if (meeting.source === "captions") return "Pelas legendas do Meet";
  if (meeting.source === "app") return "Pelo app no computador";
  if (meeting.source === "granola") return "Trazida do Granola";
  const mic = meeting.audioSources.includes("mic");
  const tab = meeting.audioSources.includes("tab");
  if (mic && tab) return "Pelo microfone e pelo som da aba";
  if (tab) return "Pelo som da aba";
  return "Pelo microfone";
}

export type ClientSpeakerOrigin = "manual" | "recorder" | "meet" | "calendar" | "ai";

export type ClientSpeaker = {
  speaker: string;
  anonymous: boolean;
  userId: string | null;
  avatarUrl: string | null;
  email: string | null;
  origin: ClientSpeakerOrigin | null;
  confirmed: boolean;
  voice: ClientVoiceHint | null;
};

export type ClientVoiceSource = "mic" | "call";

export type ClientVoiceHint = { source: ClientVoiceSource; sample: string | null };

export type ClientVoiceDetails = {
  speaker: string;
  source: ClientVoiceSource | null;
  lineCount: number;
  firstAt: string | null;
  lastAt: string | null;
  firstKey: string | null;
  excerpts: { key: string; at: string; text: string; before: { speaker: string; text: string } | null }[];
  repeats: { count: number; speaker: string } | null;
  invitees: { userId: string | null; name: string; email: string; avatarUrl: string | null }[];
};

export type ClientPerson = { userId: string; name: string; email: string; avatarUrl: string | null };
