import type { Pool } from "pg";
import { loadCapturePreferences } from "./capture-preferences";
import { countPendingChunks } from "./chunks";
import { liveTranscriptionOn } from "./config";
import { endToEndFor } from "./e2e-keys";
import { listFolderMembers } from "./folders";
import { clockTime, countLabel, dayKey, dayLabel, durationLabel, peopleSummary, whenChip, whenLabel } from "./format";
import { initialsOf } from "./identity";
import { meetingAccess, type MeetingAccess } from "./meeting-access";
import { canContinueMeeting } from "./meeting-continue";
import { meetingChip, meetingSubtitle, viewerSharesItem } from "./meeting-list-view";
import { faceOf, participantNames, toneOf, withoutViewer } from "./faces";
import { noteParticipants } from "./meeting-participants";
import { listMeetingShares, sharePersonFor } from "./meeting-shares";
import { fillMissingSpeakers } from "./meeting-speakers";
import { countOutsideSpeakers, listSpeakers, listTranscriptLines, loadNote, loadSidebar, type MeetingForViewer, type MeetingListItem } from "./meetings";
import { listPersonalFolderChoices } from "./personal-folders";
import { listScreenshots } from "./screenshots";
import { summaryFailureCopy } from "./summary-failure";
import { loadDoneTaskIds, taskBelongsTo } from "./tasks";
import { listTemplatesForUser, pickTemplate } from "./templates";
import { thermometerHeading } from "./notes/thermometer";
import { ownRecordingInstead } from "./own-recording";
import { isSealedMeeting } from "./sealed-guard";
import { findUserById, type User } from "./users";
import { summaryProgress } from "./summary-progress";

const AUDIENCE_SHOWN = 3;

function accessHeaderOf(access: MeetingAccess) {
  return {
    kind: access.kind,
    label: access.label,
    detail: access.detail,
    face: access.people.length > 0 ? faceOf(access.people, access.peopleTotal) : null,
  };
}

export function toAppMeetingItem(item: MeetingListItem, viewerId: string, baseUrl: string, now: Date, accesses: Map<string, MeetingAccess> = new Map()) {
  const access = accesses.get(item.id) ?? meetingAccess(item.visibility, item.folderName);
  const others = withoutViewer(item.participants);
  return {
    id: item.id,
    title: item.title || "Sem título",
    startedAt: item.startedAt,
    durationSeconds: item.seconds,
    durationLabel: item.seconds > 0 ? durationLabel(item.seconds) : "",
    clock: clockTime(item.startedAt),
    dayKey: dayKey(item.startedAt),
    dayLabel: dayLabel(item.startedAt, now),
    state: item.state,
    source: item.source,
    owner: item.ownerName,
    mine: item.ownerId === viewerId,
    recorded: item.recorded,
    canShare: viewerSharesItem(item, viewerId),
    visibility: item.visibility,
    folderId: item.folderId,
    folderName: item.folderName,
    chip: meetingChip(item),
    ...(item.visibility === "people" ? { sharedWithLabel: access.label } : {}),
    accessHeader: accessHeaderOf(access),
    subtitle: meetingSubtitle(item, viewerId),
    summary: item.summary || null,
    templateName: item.templateName,
    thermometer: item.thermometer ? { level: item.thermometer, label: thermometerHeading(item.thermometer) } : null,
    face: faceOf(others.length > 0 ? others : item.participants),
    peopleLine: participantNames(others.map((person) => person.name)),
    url: `${baseUrl}/n/${item.id}`,
    sealed: item.sealed,
  };
}

export async function buildAppNoteView(pool: Pool, user: User, found: MeetingForViewer, baseUrl: string, now: Date = new Date()) {
  const { meeting, access } = found;
  const isOwner = access.role === "owner";
  if (access.canReadTranscript) {
    await fillMissingSpeakers(pool, meeting.id).catch((error) => console.error(`[aveia] could not link the speakers of ${meeting.id} to people`, error));
  }
  const [note, speakers, sidebar, templates, pendingChunks, members, outsideSpeakers, screenshots, sharePeople, personalFolders] = await Promise.all([
    loadNote(pool, meeting.id),
    access.canReadTranscript ? listSpeakers(pool, meeting.id) : Promise.resolve([]),
    isOwner ? loadSidebar(pool, { id: user.id, email: user.email }) : Promise.resolve(null),
    access.canEdit ? listTemplatesForUser(pool, user.id) : Promise.resolve([]),
    isOwner ? countPendingChunks(pool, meeting.id) : Promise.resolve(0),
    meeting.visibility === "folder" && meeting.folderId ? listFolderMembers(pool, meeting.folderId) : Promise.resolve([]),
    isOwner ? countOutsideSpeakers(pool, meeting.id) : Promise.resolve(0),
    access.canReadTranscript ? listScreenshots(pool, meeting.id) : Promise.resolve([]),
    meeting.visibility === "people" ? listMeetingShares(pool, meeting.id) : Promise.resolve([]),
    access.inTrash ? Promise.resolve([]) : listPersonalFolderChoices(pool, { id: user.id, email: user.email }, meeting.id),
  ]);
  const sealed = await isSealedMeeting(pool, meeting.id);
  const mine = sealed && !isOwner ? await ownRecordingInstead(pool, meeting.id, user.id) : null;
  const generatedTasks = note.generated?.tasks ?? [];
  const doneTaskIds = generatedTasks.length > 0 || sealed ? await loadDoneTaskIds(pool, user.id, meeting.id) : new Set<string>();
  const audiencePeople = [
    { name: meeting.ownerName, avatarUrl: meeting.ownerAvatarUrl },
    ...members.filter((member) => member.userId !== meeting.ownerId).map((member) => ({ name: member.name, avatarUrl: member.avatarUrl })),
    ...sharePeople.map((person) => ({ name: person.name || person.email, avatarUrl: person.avatarUrl })),
  ];
  const ownerEmail = isOwner ? user.email : ((await findUserById(pool, meeting.ownerId))?.email ?? "");
  const [participants, inactivityMinutes] = await Promise.all([
    noteParticipants(
      pool,
      { id: meeting.id, speakers, ownerId: meeting.ownerId, ownerName: meeting.ownerName, ownerEmail, ownerAvatarUrl: meeting.ownerAvatarUrl },
      { id: user.id, email: user.email },
      isOwner,
    ),
    isOwner && meeting.endedReason === "inactivity" ? loadCapturePreferences(pool, meeting.ownerId).then((preferences) => preferences.inactivityStopMinutes) : Promise.resolve(null),
  ]);
  const suggestedTemplate = access.canEdit ? pickTemplate(templates, meeting.templateId, meeting.title, user.id) : null;
  const startedAt = meeting.startedAt.toISOString();
  return {
    meeting: {
      id: meeting.id,
      title: meeting.title || "Sem título",
      state: meeting.state,
      summaryError: meeting.summaryError,
      summaryFailure:
        meeting.state === "summary-failed"
          ? summaryFailureCopy({ summaryError: meeting.summaryError, source: meeting.source, pendingChunks: isOwner ? pendingChunks : null })
          : null,
      source: meeting.source,
      audioSources: meeting.audioSources,
      visibility: meeting.visibility,
      folderId: meeting.folderId,
      folderName: meeting.folderName,
      onEndFolderId: isOwner ? meeting.onEndFolderId : null,
      shareTranscript: meeting.shareTranscript,
      templateId: meeting.templateId,
      owner: meeting.ownerName,
      mine: isOwner,
      startedAt,
      endedAt: meeting.endedAt ? meeting.endedAt.toISOString() : null,
      durationSeconds: meeting.seconds,
      endedReason: meeting.endedReason,
      summaryProgress: summaryProgress(meeting),
      whenLabel: whenChip(startedAt, meeting.seconds, now),
      startedLabel: whenLabel(startedAt, now),
      peopleLabel: speakers.length > 4 ? countLabel(speakers.length, "pessoa", "pessoas") : peopleSummary(speakers, 5),
      url: `${baseUrl}/n/${meeting.id}`,
      sealed,
      mergedInto: access.inTrash ? meeting.mergedInto : mine,
      resumedAt: meeting.resumedAt.map((at) => at.toISOString()),
      canContinue:
        isOwner &&
        access.canEdit &&
        canContinueMeeting(
          { ownerId: meeting.ownerId, state: meeting.state, source: meeting.source, startedAt: meeting.startedAt, trashed: meeting.deletedAt !== null, merged: meeting.mergedInto !== null, sealed },
          user.id,
          now,
          endToEndFor(user),
        ),
    },
    access: {
      role: access.role === "none" ? "link" : access.role,
      canEdit: access.canEdit,
      canShare: access.canShare,
      canReadTranscript: access.canReadTranscript,
      inTrash: access.inTrash,
    },
    myNotes: access.canReadOwnerNotes ? note.myNotes : "",
    generated: note.generated
      ? {
          summary: note.generated.summary,
          sections: note.generated.sections,
          templateName: note.generated.templateName,
          ...(note.generated.thermometer ? { thermometer: note.generated.thermometer } : {}),
          ...(access.canReadTranscript && note.generated.prints && Object.keys(note.generated.prints).length > 0 ? { prints: note.generated.prints } : {}),
        }
      : null,
    screenshots,
    tasks: generatedTasks.map((task) => ({
      id: task.id,
      text: task.text,
      owner: task.owner,
      kind: task.kind,
      mine: taskBelongsTo(task, user.name, isOwner),
      done: doneTaskIds.has(task.id),
    })),
    audience: audiencePeople.slice(0, AUDIENCE_SHOWN).map((person) => ({ name: person.name, initials: initialsOf(person.name), avatarUrl: person.avatarUrl })),
    audienceExtra: Math.max(0, audiencePeople.length - AUDIENCE_SHOWN),
    templates: templates.map((template) => ({ id: template.id, name: template.name })),
    suggestedTemplateId: suggestedTemplate?.id ?? null,
    folders: (sidebar?.folders ?? [])
      .filter((folder) => folder.isMember)
      .map((folder) => ({ id: folder.id, name: folder.name, color: folder.color, memberCount: folder.memberCount, isPublic: folder.isPublic })),
    pendingChunks,
    outsideSpeakers,
    participants: participants.map((person) => ({
      name: person.name,
      initials: person.initials,
      photoUrl: person.photoUrl,
      tone: person.isViewer ? "me" : toneOf(person.name),
      email: person.email,
      recorded: person.recorded,
      spoke: person.spoke,
      added: person.added,
      invited: person.invited,
      ...(person.receivedAt ? { receivedAt: person.receivedAt } : {}),
    })),
    canEditParticipants: isOwner && access.canEdit,
    personalFolders,
    inactivityMinutes,
    sharePeople: access.canShare ? sharePeople.map((person) => sharePersonFor(person, user.id, isOwner)) : [],
    canShareWithPeople: access.canShare,
    ...(sealed ? { doneTaskIds: [...doneTaskIds] } : {}),
  };
}

export async function buildAppLiveView(pool: Pool, found: MeetingForViewer, since: Date | null) {
  const { meeting, access } = found;
  const [lines, pendingChunks] = await Promise.all([
    access.canReadTranscript ? listTranscriptLines(pool, meeting.id, since) : Promise.resolve([]),
    access.role === "owner" ? countPendingChunks(pool, meeting.id) : Promise.resolve(0),
  ]);
  return {
    state: meeting.state,
    startedAt: meeting.startedAt.toISOString(),
    now: new Date().toISOString(),
    transcriptAvailable: access.canReadTranscript,
    liveTranscript: liveTranscriptionOn(),
    pendingChunks,
    lines,
  };
}
