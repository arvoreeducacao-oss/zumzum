import { withTransaction } from "./db";
import { notFound } from "./errors";
import { isUuid, json, readJsonBody, type AppRouteInput } from "./http";
import { isMeetingId } from "./ids";
import {
  addMeetingToPersonalFolder,
  createPersonalFolder,
  deletePersonalFolder,
  listPersonalFolderChoices,
  removeMeetingFromPersonalFolder,
  renamePersonalFolder,
} from "./personal-folders";

type FolderParams = { id: string };
type FolderMeetingParams = { id: string; meetingId: string };

function requireFolderId(id: string): void {
  if (!isUuid(id)) throw notFound("Não encontrei essa pasta.");
}

function requireMeetingId(id: unknown): asserts id is string {
  if (!isMeetingId(id)) throw notFound("Não encontrei essa reunião.");
}

export async function createFolderForViewer({ request, user, pool }: AppRouteInput<Record<string, string>>): Promise<Response> {
  const body = await readJsonBody(request);
  const name = typeof body.name === "string" ? body.name : "";
  const meetingId = body.meetingId === undefined ? null : body.meetingId;
  if (meetingId !== null) requireMeetingId(meetingId);
  const viewer = { id: user.id, email: user.email };
  const folder = await withTransaction(pool, async (db) => {
    const saved = await createPersonalFolder(db, user.id, name);
    if (meetingId !== null) await addMeetingToPersonalFolder(db, saved.id, meetingId, viewer);
    return saved;
  });
  return json(folder, { status: folder.created ? 201 : 200 });
}

export async function listFolderChoicesForMeeting({ request, user, pool }: AppRouteInput<Record<string, string>>): Promise<Response> {
  const meetingId = new URL(request.url).searchParams.get("meetingId") ?? "";
  requireMeetingId(meetingId);
  const folders = await listPersonalFolderChoices(pool, { id: user.id, email: user.email }, meetingId);
  return json({ folders });
}

export async function renameFolder({ request, user, params, pool }: AppRouteInput<FolderParams>): Promise<Response> {
  requireFolderId(params.id);
  const body = await readJsonBody(request);
  await renamePersonalFolder(pool, params.id, user.id, typeof body.name === "string" ? body.name : "");
  return json({ ok: true });
}

export async function deleteFolder({ user, params, pool }: AppRouteInput<FolderParams>): Promise<Response> {
  requireFolderId(params.id);
  await deletePersonalFolder(pool, params.id, user.id);
  return json({ ok: true });
}

export async function putMeetingInFolder({ request, user, params, pool }: AppRouteInput<FolderParams>): Promise<Response> {
  requireFolderId(params.id);
  const body = await readJsonBody(request);
  requireMeetingId(body.meetingId);
  await addMeetingToPersonalFolder(pool, params.id, body.meetingId, { id: user.id, email: user.email });
  return json({ ok: true });
}

export async function takeMeetingOutOfFolder({ user, params, pool }: AppRouteInput<FolderMeetingParams>): Promise<Response> {
  requireFolderId(params.id);
  requireMeetingId(params.meetingId);
  await removeMeetingFromPersonalFolder(pool, params.id, params.meetingId, user.id);
  return json({ ok: true });
}
