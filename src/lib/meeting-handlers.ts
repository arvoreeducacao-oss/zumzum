import type { Pool } from "pg";
import { loadAiCredential } from "./ai-keys";
import { buildMeetingAskContext, canAnswerQuestions, readAskHistory, streamAnswer } from "./ask";
import { allowedDomains, LIMITS } from "./config";
import { meetingCipher, userCipherForWrite } from "./content";
import { withTransaction } from "./db";
import { endToEndFor } from "./e2e-keys";
import { dropRevokedWraps, listPendingWraps } from "./e2e-sharing";
import { badRequest, forbidden, HttpError, notFound } from "./errors";
import { isUuid, json, readJsonBody, type AppRouteInput } from "./http";
import { normalizeEmail } from "./identity";
import { refuseSealed } from "./sealed-guard";
import { changeParticipantShares, cleanShareEmails, PARTICIPANT_ADDS_PEOPLE_ONLY, ShareEmailsRefused } from "./meeting-shares";
import { assignSpeaker, directoryPersonEmail, fillMissingSpeakers, findDirectoryName, listMeetingSpeakers, mergeSpeakers, searchPeople, type SpeakerMerge } from "./meeting-speakers";
import {
  addAudioSource,
  hasTranscriptLines,
  isActiveFolderMember,
  listMeetingsForViewer,
  listSpeakers,
  loadNote,
  loadSidebar,
  moveMeetingToTrash,
  restoreMeetingFromTrash,
  saveMyNotes,
  setMeetingSharing,
  setMeetingState,
  updateMeetingFields,
  type MeetingForViewer,
} from "./meetings";
import { draftFollowUp, gatewayFollowUpModel } from "./notes/follow-up";
import { notesToPlainText } from "./notes/schema";
import { listPersonalFolderChoices } from "./personal-folders";
import { requireEditableMeeting, requireOwnedMeeting, requireReadableMeeting, summarizeInBackground } from "./route-helpers";
import { isTaskId, markTask } from "./tasks";
import { loadTemplateForUser } from "./templates";
import { findUserById, type User } from "./users";
import { dropRepeatedLines, voiceDetails } from "./voice-details";

type MeetingParams = { id: string };
type TaskParams = { id: string; taskId: string };

const MEETINGS_IN_ASK_CONTEXT = 25;

function readQuestion(body: Record<string, unknown>): string {
  const question = typeof body.question === "string" ? body.question.trim() : "";
  if (!question) throw badRequest("Escreva a pergunta.");
  if (question.length > LIMITS.questionChars) throw badRequest("A pergunta ficou longa demais.");
  if (!canAnswerQuestions()) {
    throw new HttpError(503, "no-key", "As perguntas estão desligadas: falta configurar a chave de IA.");
  }
  return question;
}

export async function askAcrossMeetings({ request, user, pool }: AppRouteInput<unknown>): Promise<Response> {
  const body = await readJsonBody(request);
  const question = readQuestion(body);
  const history = readAskHistory(body.history, LIMITS.questionChars);
  const meetings = await listMeetingsForViewer(pool, { id: user.id, email: user.email }, { kind: "all" }, "", MEETINGS_IN_ASK_CONTEXT);
  const blocks: string[] = [];
  for (const meeting of meetings) {
    const note = await loadNote(pool, meeting.id);
    if (!note.generated) continue;
    blocks.push(`<reuniao data="${meeting.startedAt}">\n${notesToPlainText(meeting.title, note.generated)}\n</reuniao>`);
  }
  if (blocks.length === 0) throw badRequest("Ainda não há reunião com notas para consultar.");
  return streamAnswer({
    credential: await loadAiCredential(pool, user.id),
    context: `Notas das reuniões mais recentes que esta pessoa pode ver:\n\n${blocks.join("\n\n")}`,
    question,
    history,
    onFinish: async (answer) => {
      const cipher = await userCipherForWrite(pool, user.id);
      await pool.query("INSERT INTO ask_messages (meeting_id, user_id, question, answer) VALUES (NULL, $1, $2, $3)", [user.id, cipher.seal(question), cipher.seal(answer)]);
    },
  });
}

export async function askAboutMeeting({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting, access } = await requireReadableMeeting(pool, params.id, user);
  await refuseSealed(pool, params.id);
  const body = await readJsonBody(request);
  const question = readQuestion(body);
  const history = readAskHistory(body.history, LIMITS.questionChars);
  const context = await buildMeetingAskContext(pool, meeting, access);
  return streamAnswer({
    credential: await loadAiCredential(pool, user.id),
    context,
    question,
    history,
    onFinish: async (answer) => {
      const cipher = await meetingCipher(pool, meeting.id);
      await pool.query("INSERT INTO ask_messages (meeting_id, user_id, question, answer) VALUES ($1, $2, $3, $4)", [meeting.id, user.id, cipher.seal(question), cipher.seal(answer)]);
    },
  });
}

export async function saveMeetingMyNotes({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting, access } = await requireOwnedMeeting(pool, params.id, user);
  await refuseSealed(pool, params.id);
  if (!access.canEdit) throw forbidden("Tire a reunião da lixeira antes de mudar.");
  const body = await readJsonBody(request, LIMITS.myNotesChars * 4 + 1024);
  if (typeof body.myNotes !== "string") throw badRequest("Faltou o texto das anotações.");
  if (body.myNotes.length > LIMITS.myNotesChars) throw badRequest("As anotações passaram do tamanho permitido.");
  await saveMyNotes(pool, meeting.id, body.myNotes);
  return json({ ok: true, savedAt: new Date().toISOString() });
}

export async function updateMeeting({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting, access } = await requireEditableMeeting(pool, params.id, user);
  if (!access.canEdit) throw forbidden("Tire a reunião da lixeira antes de mudar.");
  const body = await readJsonBody(request);
  const fields: { title?: string; onEndFolderId?: string | null; templateId?: string | null } = {};
  if (typeof body.title === "string") {
    await refuseSealed(pool, meeting.id);
    const title = body.title.trim().slice(0, LIMITS.titleChars);
    if (!title) throw badRequest("O título não pode ficar vazio.");
    fields.title = title;
  }
  const isOwner = access.role === "owner";
  if ((body.onEndFolderId !== undefined || body.addSource !== undefined) && !isOwner) throw forbidden("Só quem é dono da reunião pode mudar isso.");
  if (body.onEndFolderId === null) fields.onEndFolderId = null;
  if (isUuid(body.onEndFolderId)) {
    if (!(await isActiveFolderMember(pool, body.onEndFolderId, user.id))) {
      throw forbidden("Você não está nesse time.");
    }
    fields.onEndFolderId = body.onEndFolderId;
  }
  if (isUuid(body.templateId)) {
    const template = await loadTemplateForUser(pool, user.id, body.templateId);
    if (!template) throw badRequest("Não encontrei esse modelo.");
    fields.templateId = template.id;
  }
  if (body.addSource === "mic" || body.addSource === "tab") {
    if (meeting.source !== "audio" || meeting.state !== "recording") throw badRequest("Só dá para juntar o microfone ou uma aba a uma gravação em curso.");
    await addAudioSource(pool, meeting.id, body.addSource);
  }
  await updateMeetingFields(pool, meeting.id, fields);
  return json({ ok: true });
}

export async function readOnEnd({ user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting } = await requireOwnedMeeting(pool, params.id, user);
  const viewer = { id: user.id, email: user.email };
  const [sidebar, personalFolders] = await Promise.all([loadSidebar(pool, viewer), listPersonalFolderChoices(pool, viewer, meeting.id)]);
  const folders = sidebar.folders
    .filter((folder) => folder.isMember)
    .map(({ id, name, color, memberCount, isPublic }) => ({ id, name, color, memberCount, isPublic }));
  return json({ onEndFolderId: meeting.onEndFolderId, folders, personalFolders });
}

export async function trashMeeting({ user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting } = await requireOwnedMeeting(pool, params.id, user);
  if (meeting.state === "recording") throw badRequest("Pare a gravação antes de mandar para a lixeira.");
  await moveMeetingToTrash(pool, meeting.id);
  return json({ ok: true });
}

export async function restoreMeeting({ user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting } = await requireOwnedMeeting(pool, params.id, user);
  await restoreMeetingFromTrash(pool, meeting.id);
  return json({ ok: true });
}

async function shareAsParticipant(pool: Pool, user: User, { meeting, access }: MeetingForViewer, body: Record<string, unknown>): Promise<Response> {
  if (!access.canShare) throw forbidden("Só quem participou da chamada compartilha esta reunião.");
  if (body.visibility !== "people") throw forbidden(PARTICIPANT_ADDS_PEOPLE_ONLY);
  const owner = await findUserById(pool, meeting.ownerId);
  try {
    const emails = cleanShareEmails(body.emails, allowedDomains(), owner?.email ?? "");
    await withTransaction(pool, async (db) => {
      await changeParticipantShares(db, meeting.id, user.id, emails);
      await dropRevokedWraps(db, { meetingId: meeting.id });
    });
  } catch (error) {
    if (error instanceof ShareEmailsRefused) throw badRequest(error.message);
    throw error;
  }
  if (!endToEndFor(user)) return json({ ok: true });
  return json({ ok: true, pendingWraps: await listPendingWraps(pool, user.id, { meetingId: meeting.id }) });
}

export async function shareMeeting({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const found = await requireReadableMeeting(pool, params.id, user);
  const body = await readJsonBody(request);
  if (found.access.role !== "owner") return shareAsParticipant(pool, user, found, body);
  const { meeting, access } = found;
  if (!access.canEdit) throw forbidden("Tire a reunião da lixeira antes de mudar.");
  const visibility = body.visibility;
  if (visibility !== "private" && visibility !== "folder" && visibility !== "link" && visibility !== "people") {
    throw badRequest("Escolha quem pode ver a reunião.");
  }
  let emails: string[] = [];
  if (visibility === "people") {
    try {
      emails = cleanShareEmails(body.emails, allowedDomains(), user.email);
    } catch (error) {
      if (error instanceof ShareEmailsRefused) throw badRequest(error.message);
      throw error;
    }
  }
  let folderId: string | null = null;
  if (visibility === "folder") {
    if (!isUuid(body.folderId)) throw badRequest("Escolha o time.");
    if (!(await isActiveFolderMember(pool, body.folderId, user.id))) throw forbidden("Você não está nesse time.");
    folderId = body.folderId;
  }
  await withTransaction(pool, async (db) => {
    await setMeetingSharing(db, meeting.id, {
      visibility,
      folderId,
      shareTranscript: body.shareTranscript !== false,
      emails,
      sharedBy: user.id,
    });
    await dropRevokedWraps(db, { meetingId: meeting.id });
  });
  if (!endToEndFor(user)) return json({ ok: true });
  return json({ ok: true, pendingWraps: await listPendingWraps(pool, user.id, { meetingId: meeting.id }) });
}

const SPEAKER_NAME_MAX_CHARS = 60;

function cleanSpeakerName(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

export async function listMeetingSpeakersForViewer({ user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting, access } = await requireReadableMeeting(pool, params.id, user);
  if (!access.canReadTranscript) return json({ speakers: [] });
  await fillMissingSpeakers(pool, meeting.id).catch((error) => console.error(`[aveia] could not link the speakers of ${meeting.id} to people`, error));
  return json({ speakers: await listMeetingSpeakers(pool, meeting.id, { withEmail: access.canEdit }) });
}

export async function assignMeetingSpeaker({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting, access } = await requireEditableMeeting(pool, params.id, user);
  await refuseSealed(pool, params.id);
  if (!access.canEdit) throw forbidden("Tire a reunião da lixeira antes de mudar.");
  if (meeting.state === "recording" || meeting.state === "summarizing") throw badRequest("Espere a nota ficar pronta para corrigir quem fala.");
  const body = await readJsonBody(request);
  const from = typeof body.from === "string" ? body.from : "";
  if (typeof body.into === "string") return mergeMeetingSpeakers(pool, meeting.id, { from, into: body.into });
  const directoryEmail = directoryPersonEmail(body.userId);
  const pickedUserId = directoryEmail ? null : body.userId;
  const person = pickedUserId === undefined || pickedUserId === null ? null : isUuid(pickedUserId) ? await findUserById(pool, pickedUserId) : null;
  if (pickedUserId !== undefined && pickedUserId !== null && !person) throw badRequest("Não encontrei essa pessoa no ZumZum.");
  const rawEmail = person ? null : (directoryEmail ?? cleanSpeakerName(body.email));
  const email = rawEmail ? normalizeEmail(rawEmail) : null;
  if (rawEmail && !email) throw badRequest("Esse e-mail não parece válido.");
  const directoryName = directoryEmail ? await findDirectoryName(pool, directoryEmail) : "";
  const name = cleanSpeakerName(body.name ?? body.to) || person?.name || directoryName;
  if (!name) throw badRequest("Escreva o nome de quem fala.");
  if (name.length > SPEAKER_NAME_MAX_CHARS) throw badRequest("O nome ficou longo demais.");
  if (!(await listSpeakers(pool, meeting.id)).includes(from)) throw notFound("Ninguém fala com esse nome nesta reunião.");
  const result = await assignSpeaker(pool, meeting.id, user.id, { from, name, userId: person?.id ?? null, email });
  return json({ ...result, speakers: await listMeetingSpeakers(pool, meeting.id, { withEmail: true }) });
}

async function mergeMeetingSpeakers(pool: Pool, meetingId: string, merge: SpeakerMerge): Promise<Response> {
  if (merge.from === merge.into) throw badRequest("Escolha outra voz para juntar.");
  const result = await mergeSpeakers(pool, meetingId, merge);
  if (!result) throw notFound("Ninguém fala com esse nome nesta reunião.");
  return json({ ...result, speakers: await listMeetingSpeakers(pool, meetingId, { withEmail: true }) });
}

function speakerParam(request: Request): string {
  return new URL(request.url).searchParams.get("speaker") ?? "";
}

export async function readMeetingVoice({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting } = await requireEditableMeeting(pool, params.id, user);
  const voice = await voiceDetails(pool, meeting.id, speakerParam(request));
  if (!voice) throw notFound("Ninguém fala com esse nome nesta reunião.");
  return json({ voice });
}

export async function dropMeetingVoiceRepeats({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting, access } = await requireEditableMeeting(pool, params.id, user);
  if (!access.canEdit) throw forbidden("Tire a reunião da lixeira antes de mudar.");
  if (meeting.state === "recording" || meeting.state === "summarizing") throw badRequest("Espere a nota ficar pronta para corrigir quem fala.");
  const speaker = speakerParam(request);
  if (!(await listSpeakers(pool, meeting.id)).includes(speaker)) throw notFound("Ninguém fala com esse nome nesta reunião.");
  const removed = await dropRepeatedLines(pool, meeting.id, speaker);
  return json({ removed, notesChanged: false, speakers: await listMeetingSpeakers(pool, meeting.id, { withEmail: true }) });
}

export async function searchPeopleForViewer({ request, pool }: AppRouteInput<Record<string, string>>): Promise<Response> {
  const query = new URL(request.url).searchParams.get("q") ?? "";
  return json({ people: await searchPeople(pool, query, allowedDomains()) });
}

export async function regenerateMeetingNotes({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting, access } = await requireEditableMeeting(pool, params.id, user);
  await refuseSealed(pool, params.id);
  if (!access.canEdit) throw forbidden("Tire a reunião da lixeira antes de mudar.");
  if (meeting.state === "recording") throw badRequest("Pare a gravação antes de gerar as notas.");
  if (meeting.state === "summarizing") return json({ ok: true, already: true }, { status: 202 });
  if (meeting.source === "granola" && !(await hasTranscriptLines(pool, meeting.id))) {
    throw badRequest("Esta reunião veio do Granola sem transcrição. O resumo fica como veio.");
  }
  const body = await readJsonBody(request);
  let templateId: string | undefined;
  if (isUuid(body.templateId)) {
    const template = await loadTemplateForUser(pool, user.id, body.templateId);
    if (!template) throw badRequest("Não encontrei esse modelo.");
    templateId = template.id;
  }
  await setMeetingState(pool, meeting.id, "summarizing", null);
  summarizeInBackground(pool, meeting.id, meeting.ownerName, templateId, { onRequest: true });
  return json({ ok: true }, { status: 202 });
}

export async function draftMeetingFollowUp({ user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const { meeting } = await requireReadableMeeting(pool, params.id, user);
  await refuseSealed(pool, params.id);
  const note = await loadNote(pool, meeting.id);
  if (!note.generated) throw badRequest("Esta reunião ainda não tem notas para virar e-mail.");
  const model = gatewayFollowUpModel(await loadAiCredential(pool, user.id));
  if (!model) throw new HttpError(503, "no-key", "O rascunho está desligado: falta configurar a chave de IA.");
  const draft = await draftFollowUp({ title: meeting.title, ownerName: meeting.ownerName, notes: note.generated }, model).catch(() => {
    throw new HttpError(502, "model-error", "Não consegui escrever o rascunho agora. Tente de novo.");
  });
  return json(draft);
}

export async function markMeetingTask({ request, user, params, pool }: AppRouteInput<TaskParams>): Promise<Response> {
  const { meeting } = await requireReadableMeeting(pool, params.id, user);
  if (!isTaskId(params.taskId)) throw notFound("Essa tarefa não existe mais nesta nota.");
  const body = await readJsonBody(request);
  if (typeof body.done !== "boolean") throw badRequest("Diga se a tarefa está feita ou não.");
  await markTask(pool, { id: user.id, email: user.email }, meeting.id, params.taskId, body.done);
  return json({ ok: true, done: body.done });
}
