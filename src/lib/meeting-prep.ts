import type { Pool } from "pg";
import { loadAgendaEvent } from "./calendar/agenda";
import type { JoinKind } from "./calendar/agenda-items";
import { calendarSettings } from "./calendar/settings";
import { loadCapturePreferences } from "./capture-preferences";
import { photosByEmail } from "./directory";
import { initialsOf } from "./faces";
import { whenLabel } from "./format";
import type { NoteParticipant } from "./meeting-participants";
import { loadSidebar, readMeetingAs } from "./meetings";
import { listPersonalFolders, type PersonalFolderChoice } from "./personal-folders";
import { isCalendarEventId, loadPreparation } from "./preparations";
import { listDevices, type User } from "./users";

export type PreparedEvent = { id: string; title: string; startsAt: string; endsAt: string; joinUrl: string; joinKind: JoinKind };

export type MeetingPrep =
  | { state: "missing" }
  | { state: "disconnected" }
  | { state: "failed" }
  | { state: "recorded"; meetingId: string }
  | {
      state: "ready";
      event: PreparedEvent;
      whenLabel: string;
      participants: NoteParticipant[];
      teams: { id: string; name: string; memberCount: number; isPublic: boolean }[];
      onEnd: { chosen: boolean; folderId: string };
      folders: PersonalFolderChoice[];
      notes: string;
      appConnected: boolean;
      autoStart: boolean;
    };

export async function loadMeetingPrep(pool: Pool, user: User, eventId: string, now: Date): Promise<MeetingPrep> {
  if (!isCalendarEventId(eventId)) return { state: "missing" };
  const viewer = { id: user.id, email: user.email };
  const preparation = await loadPreparation(pool, user.id, eventId);
  if (preparation?.meetingId && (await readMeetingAs(pool, preparation.meetingId, viewer))) return { state: "recorded", meetingId: preparation.meetingId };

  const agenda = await loadAgendaEvent(pool, user.id, calendarSettings(), eventId, now);
  if (agenda.state === "disconnected") return { state: "disconnected" };
  if (agenda.state === "failed") return { state: "failed" };
  if (agenda.state !== "ready" || !agenda.item) return { state: "missing" };
  const item = agenda.item;

  const [sidebar, personalFolders, devices, capture] = await Promise.all([
    loadSidebar(pool, viewer),
    listPersonalFolders(pool, viewer),
    listDevices(pool, user.id, "app"),
    loadCapturePreferences(pool, user.id),
  ]);
  const teams = sidebar.folders.filter((folder) => folder.isMember).map(({ id, name, memberCount, isPublic }) => ({ id, name, memberCount, isPublic }));
  const defaultTeam = teams.some((team) => team.id === user.defaultFolderId) ? (user.defaultFolderId ?? "") : "";
  const chosenTeam = preparation?.onEndFolderId && teams.some((team) => team.id === preparation.onEndFolderId) ? preparation.onEndFolderId : "";
  const held = new Set(preparation?.personalFolderIds ?? []);
  const photos = await photosByEmail(pool, [user.email, ...item.attendees.map((person) => person.email)]);
  const participants: NoteParticipant[] = [
    { name: user.name, initials: initialsOf(user.name), photoUrl: user.avatarUrl ?? photos.get(user.email.toLowerCase()) ?? null, isViewer: true, email: user.email.toLowerCase(), recorded: false, spoke: false, added: false, invited: false },
    ...item.attendees.map((person) => ({ name: person.name, initials: initialsOf(person.name), photoUrl: photos.get(person.email) ?? null, isViewer: false, email: person.email, recorded: false, spoke: false, added: false, invited: false })),
  ];

  return {
    state: "ready",
    event: { id: item.id, title: item.title, startsAt: item.startsAt, endsAt: item.endsAt, joinUrl: item.joinUrl, joinKind: item.joinKind },
    whenLabel: whenLabel(item.startsAt, now),
    participants,
    teams,
    onEnd: preparation?.onEndChosen ? { chosen: true, folderId: chosenTeam } : { chosen: false, folderId: defaultTeam },
    folders: personalFolders.map((folder) => ({ ...folder, holdsMeeting: held.has(folder.id) })),
    notes: preparation?.myNotes ?? "",
    appConnected: devices.length > 0,
    autoStart: capture.autoStart,
  };
}
