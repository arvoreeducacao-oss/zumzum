import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import type { ClientAccess, ClientMeeting } from "@/components/meeting-types";
import { NoteView } from "@/components/NoteView";
import { PhoneOpenNote } from "@/components/phone/note/PhoneOpenNote";
import { PhoneRecordingPage } from "@/components/phone/recording/PhoneRecordingPage";
import { PhoneSavedRecording } from "@/components/phone/note/PhoneSavedRecording";
import { PhoneSealedNote } from "@/components/phone/note/PhoneSealedNote";
import type { ShareSetup } from "@/components/phone/note/ShareSheet";
import { RecordingScreen, SealedRecordingSaved } from "@/components/SealedRecording";
import { SealedNote } from "@/components/SealedNote";
import { loadCapturePreferences } from "@/lib/capture-preferences";
import { countPendingChunks, countRetryableChunks } from "@/lib/chunks";
import { hasGatewayKey } from "@/lib/config";
import { getPool } from "@/lib/db";
import { shareKeyStates } from "@/lib/e2e-sharing";
import { listFolderMembers } from "@/lib/folders";
import { dayMonthLabel, durationLabel, whenChip, whenLabel } from "@/lib/format";
import { firstNameOf, initialsOf } from "@/lib/identity";
import { isMeetingId } from "@/lib/ids";
import { listSpeakers, listTranscriptLines, loadNote, loadSidebar, readMeetingAs } from "@/lib/meetings";
import { noteParticipants } from "@/lib/meeting-participants";
import { listMeetingShares, sharePersonFor } from "@/lib/meeting-shares";
import { fillMissingSpeakers, listMeetingSpeakers } from "@/lib/meeting-speakers";
import { listScreenshots } from "@/lib/screenshots";
import { ownRecordingInstead } from "@/lib/own-recording";
import { listPersonalFolderChoices } from "@/lib/personal-folders";
import { isSealedMeeting } from "@/lib/sealed-guard";
import { sealedTitle } from "@/lib/sealed-view";
import { requireCurrentUser, usesPhoneLayout } from "@/lib/session";
import { loadDoneTaskIds, taskBelongsTo } from "@/lib/tasks";
import { findUserById } from "@/lib/users";
import { listTemplatesForUser, pickTemplate } from "@/lib/templates";
import { summaryProgress } from "@/lib/summary-progress";
import { WEB_PARTS_KEEP_MS, webRecordingPending } from "@/lib/web-sealed-parts";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Reunião" };

export default async function MeetingPage({ params, searchParams }: { params: Promise<{ id: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const user = await requireCurrentUser();
  const { id } = await params;
  if (!isMeetingId(id)) notFound();
  const pool = getPool();
  const viewer = { id: user.id, email: user.email };
  const found = await readMeetingAs(pool, id, viewer);
  if (!found) notFound();
  if (found.access.inTrash && found.meeting.mergedInto) redirect(`/n/${found.meeting.mergedInto}`);
  const { meeting, access } = found;
  const isOwner = access.role === "owner";
  const mine = isOwner ? null : await ownRecordingInstead(pool, meeting.id, user.id);
  if (mine) redirect(`/n/${mine}`);
  const webSealed = isOwner ? await webRecordingPending(pool, meeting.id) : false;
  const sharePeople = meeting.visibility === "people" ? await listMeetingShares(pool, meeting.id) : [];

  const clientMeeting: ClientMeeting = {
    id: meeting.id,
    title: meeting.title,
    state: meeting.state,
    summaryError: meeting.summaryError,
    source: meeting.source,
    audioSources: meeting.audioSources,
    visibility: meeting.visibility,
    folderId: meeting.folderId,
    folderName: meeting.folderName,
    onEndFolderId: meeting.onEndFolderId,
    templateId: meeting.templateId,
    ownerName: meeting.ownerName,
    startedAt: meeting.startedAt.toISOString(),
    seconds: meeting.seconds,
    endedReason: meeting.endedReason,
    summaryProgress: summaryProgress(meeting),
    captionsOffAt: meeting.captionsOffAt ? meeting.captionsOffAt.toISOString() : null,
    inTrash: access.inTrash,
    resumedAt: meeting.resumedAt.map((at) => at.toISOString()),
    sharePeople: access.canShare ? sharePeople.map((person) => sharePersonFor(person, user.id, isOwner)) : [],
  };
  const clientAccess: ClientAccess = {
    role: access.role === "none" ? "link" : access.role,
    canReadTranscript: access.canReadTranscript,
    canEdit: access.canEdit,
    canShare: access.canShare,
  };

  const [note, lines, sidebar] = await Promise.all([
    loadNote(pool, meeting.id),
    access.canReadTranscript ? listTranscriptLines(pool, meeting.id) : Promise.resolve([]),
    isOwner ? loadSidebar(pool, viewer) : Promise.resolve(null),
  ]);
  const folders = (sidebar?.folders ?? []).filter((folder) => folder.isMember).map((folder) => ({ id: folder.id, name: folder.name, color: folder.color, memberCount: folder.memberCount, isPublic: folder.isPublic }));
  const members = meeting.visibility === "folder" && meeting.folderId ? await listFolderMembers(pool, meeting.folderId) : [];
  const audiencePeople = [
    { name: meeting.ownerName, avatarUrl: meeting.ownerAvatarUrl },
    ...members.filter((member) => member.userId !== meeting.ownerId).map((member) => ({ name: member.name, avatarUrl: member.avatarUrl })),
    ...sharePeople.map((person) => ({ name: person.name || person.email, avatarUrl: person.avatarUrl })),
  ];
  const shownAudience = audiencePeople.slice(0, 3).map((person) => ({ name: person.name, initials: initialsOf(person.name), avatarUrl: person.avatarUrl }));
  const audienceExtra = Math.max(0, audiencePeople.length - shownAudience.length);

  const phone = await usesPhoneLayout();
  const sealed = webSealed || (await isSealedMeeting(pool, meeting.id));
  const recordingNow = meeting.state === "recording" && isOwner && access.canEdit;

  if (recordingNow && !(phone && sealed)) {
    const [recordingSpeakers, recordingFolders, recordingTemplates] = await Promise.all([listSpeakers(pool, meeting.id), listPersonalFolderChoices(pool, viewer, meeting.id), listTemplatesForUser(pool, user.id)]);
    const recordingTemplate = pickTemplate(recordingTemplates, meeting.templateId, meeting.title, user.id);
    const recordingParticipants = await noteParticipants(
      pool,
      { id: meeting.id, speakers: recordingSpeakers, ownerId: meeting.ownerId, ownerName: meeting.ownerName, ownerEmail: user.email, ownerAvatarUrl: meeting.ownerAvatarUrl },
      viewer,
      true,
    );
    return (
      <RecordingScreen
        sealedOnServer={webSealed}
        meeting={{ ...clientMeeting, templateId: recordingTemplate?.id ?? clientMeeting.templateId }}
        initialNotes={note.myNotes}
        initialLines={lines}
        folders={folders}
        personalFolders={recordingFolders}
        participants={recordingParticipants}
        whenLabel={whenLabel(clientMeeting.startedAt)}
        serverNow={new Date().toISOString()}
        templates={recordingTemplates.map((template) => ({ id: template.id, name: template.name }))}
        audience={shownAudience}
        audienceExtra={audienceExtra}
      />
    );
  }

  const openShare = (await searchParams).compartilhar === "1";
  if (webSealed && !phone) return <SealedRecordingSaved when={whenChip(clientMeeting.startedAt, meeting.seconds)} />;

  if (sealed) {
    const ownerEmail = isOwner ? user.email : ((await findUserById(pool, meeting.ownerId))?.email ?? "");
    const sealedParticipants = await noteParticipants(
      pool,
      { id: meeting.id, speakers: [], ownerId: meeting.ownerId, ownerName: meeting.ownerName, ownerEmail, ownerAvatarUrl: meeting.ownerAvatarUrl },
      viewer,
      isOwner,
    );
    if (phone) {
      const [personalFolders, doneTaskIds, keyStates] = await Promise.all([
        access.inTrash ? Promise.resolve([]) : listPersonalFolderChoices(pool, viewer, meeting.id),
        loadDoneTaskIds(pool, user.id, meeting.id),
        access.canShare && meeting.visibility === "people" ? shareKeyStates(pool, meeting.id) : Promise.resolve(null),
      ]);
      const frame = {
        meeting: clientMeeting,
        title: sealedTitle(clientMeeting.startedAt),
        when: whenChip(clientMeeting.startedAt, meeting.seconds),
        participants: sealedParticipants,
        personalFolders,
        share: { folders, shareTranscript: meeting.shareTranscript, keyStates: keyStates ? Object.fromEntries(keyStates) : null } satisfies ShareSetup,
        openShare,
      };
      if (recordingNow) return <PhoneRecordingPage {...frame} />;
      if (webSealed) return <PhoneSavedRecording {...frame} erasedOn={meeting.endedAt ? dayMonthLabel(new Date(meeting.endedAt.getTime() + WEB_PARTS_KEEP_MS).toISOString()) : null} />;
      return <PhoneSealedNote {...frame} role={clientAccess.role} canShare={access.canShare} viewer={{ name: user.name, email: user.email }} ownerEmail={ownerEmail} taskDoneIds={[...doneTaskIds]} />;
    }
    return (
      <SealedNote
        meeting={clientMeeting}
        title={sealedTitle(clientMeeting.startedAt)}
        isOwner={isOwner}
        whenLabel={whenLabel(clientMeeting.startedAt)}
        durationLabel={meeting.seconds > 0 ? durationLabel(meeting.seconds) : ""}
        participants={sealedParticipants}
        byLink={access.role === "link" ? { ownerEmail } : null}
        inTeam={access.role === "folder"}
      />
    );
  }

  const mayRetryAudio = isOwner && access.canEdit && meeting.source === "audio" && meeting.state === "summary-failed" && hasGatewayKey();
  const [templates, pendingChunks, retryableChunks, speakers, speakerIdentities, personalFolders, screenshots] = await Promise.all([
    access.canEdit ? listTemplatesForUser(pool, user.id) : Promise.resolve([]),
    isOwner ? countPendingChunks(pool, meeting.id) : Promise.resolve(0),
    mayRetryAudio ? countRetryableChunks(pool, meeting.id) : Promise.resolve(0),
    access.canReadTranscript ? listSpeakers(pool, meeting.id) : Promise.resolve([]),
    access.canReadTranscript
      ? fillMissingSpeakers(pool, meeting.id)
          .catch((error) => console.error(`[aveia] não consegui completar quem fala em ${meeting.id}`, error))
          .then(() => listMeetingSpeakers(pool, meeting.id, { withEmail: access.canEdit }))
      : Promise.resolve([]),
    access.inTrash ? Promise.resolve([]) : listPersonalFolderChoices(pool, viewer, meeting.id),
    access.canReadTranscript ? listScreenshots(pool, meeting.id) : Promise.resolve([]),
  ]);

  const ownerEmail = isOwner ? user.email : ((await findUserById(pool, meeting.ownerId))?.email ?? "");
  const [participants, inactivityMinutes] = await Promise.all([
    noteParticipants(
      pool,
      { id: meeting.id, speakers: access.canReadTranscript ? speakers : [], ownerId: meeting.ownerId, ownerName: meeting.ownerName, ownerEmail, ownerAvatarUrl: meeting.ownerAvatarUrl },
      viewer,
      isOwner,
    ),
    isOwner && meeting.endedReason === "inactivity" ? loadCapturePreferences(pool, meeting.ownerId).then((preferences) => preferences.inactivityStopMinutes) : Promise.resolve(null),
  ]);

  const tasks = note.generated?.tasks ?? [];
  const doneTaskIds = tasks.length > 0 ? [...(await loadDoneTaskIds(pool, user.id, meeting.id))] : [];
  const mineTaskIds = tasks.filter((task) => taskBelongsTo(task, user.name, isOwner)).map((task) => task.id);

  const keepsGranolaNotes = meeting.source === "granola" && !meeting.templateId;
  const suggestedTemplate = access.canEdit && !keepsGranolaNotes ? pickTemplate(templates, meeting.templateId, meeting.title, user.id) : null;

  const shownNote = { myNotes: access.canReadOwnerNotes ? note.myNotes : "", generated: note.generated };
  if (phone) {
    return (
      <PhoneOpenNote
        meeting={{ ...clientMeeting, templateId: suggestedTemplate?.id ?? clientMeeting.templateId }}
        access={clientAccess}
        note={shownNote}
        lines={lines}
        screenshots={screenshots}
        speakers={speakerIdentities}
        templates={templates.map((template) => ({ id: template.id, name: template.name }))}
        personalFolders={personalFolders}
        share={{ folders, shareTranscript: meeting.shareTranscript, keyStates: null }}
        pendingChunks={pendingChunks}
        retryPendingOnOpen={retryableChunks > 0}
        openShare={openShare}
        when={whenChip(clientMeeting.startedAt, meeting.seconds)}
        participants={participants}
        inactivityMinutes={inactivityMinutes}
        viewerFirstName={firstNameOf(user.name)}
        taskDoneIds={doneTaskIds}
        taskMineIds={mineTaskIds}
      />
    );
  }

  return (
    <NoteView
      meeting={{ ...clientMeeting, templateId: suggestedTemplate?.id ?? clientMeeting.templateId }}
      access={clientAccess}
      note={shownNote}
      lines={lines}
      screenshots={screenshots}
      speakers={speakerIdentities}
      templates={templates.map((template) => ({ id: template.id, name: template.name }))}
      folders={folders}
      personalFolders={personalFolders}
      pendingChunks={pendingChunks}
      retryPendingOnOpen={retryableChunks > 0}
      openShare={openShare}
      whenLabel={whenLabel(clientMeeting.startedAt)}
      participants={participants}
      inactivityMinutes={inactivityMinutes}
      audience={shownAudience}
      audienceExtra={audienceExtra}
      viewerFirstName={firstNameOf(user.name)}
      taskDoneIds={doneTaskIds}
      taskMineIds={mineTaskIds}
    />
  );
}
