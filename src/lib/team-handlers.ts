import { isAdmin, requireAdmin } from "./admin";
import { badRequest, notFound } from "./errors";
import {
  addFolderMemberByEmail,
  archiveFolder,
  createFolder,
  listFolderMembers,
  listTeamsForAdmin,
  loadFolderForViewer,
  removeFolderMember,
  updateFolder,
} from "./folders";
import { addGlossaryTerm, GLOSSARY_LIMITS, listTeamGlossary, removeGlossaryTerm } from "./glossary";
import { isUuid, json, readJsonBody, type AppRouteInput } from "./http";
import { initialsOf } from "./identity";

type TeamParams = { id: string };
type TermParams = { id: string; termId: string };

function requireTeamId(id: string): void {
  if (!isUuid(id)) throw notFound("Não encontrei esse time.");
}

export async function createTeam({ request, user, pool }: AppRouteInput<Record<string, string>>): Promise<Response> {
  requireAdmin(user);
  const body = await readJsonBody(request);
  const id = await createFolder(pool, user.id, typeof body.name === "string" ? body.name : "", {
    isPublic: body.isPublic === true,
    joinCreator: false,
  });
  return json({ id }, { status: 201 });
}

export async function updateTeam({ request, user, params, pool }: AppRouteInput<TeamParams>): Promise<Response> {
  requireTeamId(params.id);
  const body = await readJsonBody(request);
  await updateFolder(pool, params.id, user, {
    name: typeof body.name === "string" ? body.name : undefined,
    isPublic: typeof body.isPublic === "boolean" ? body.isPublic : undefined,
  });
  return json({ ok: true });
}

export async function archiveTeam({ user, params, pool }: AppRouteInput<TeamParams>): Promise<Response> {
  requireTeamId(params.id);
  await archiveFolder(pool, params.id, user);
  return json({ ok: true });
}

export async function addTeamMember({ request, user, params, pool }: AppRouteInput<TeamParams>): Promise<Response> {
  requireTeamId(params.id);
  const body = await readJsonBody(request);
  const member = await addFolderMemberByEmail(pool, params.id, user, typeof body.email === "string" ? body.email : "");
  return json({ member }, { status: 201 });
}

export async function removeTeamMember({ request, user, params, pool }: AppRouteInput<TeamParams>): Promise<Response> {
  requireTeamId(params.id);
  const body = await readJsonBody(request);
  if (!isUuid(body.userId)) throw badRequest("Informe quem sai do time.");
  await removeFolderMember(pool, params.id, user, body.userId);
  return json({ ok: true });
}

export async function listTeamTerms({ user, params, pool }: AppRouteInput<TeamParams>): Promise<Response> {
  requireTeamId(params.id);
  return json({ terms: await listTeamGlossary(pool, params.id, user) });
}

export async function addTeamTerm({ request, user, params, pool }: AppRouteInput<TeamParams>): Promise<Response> {
  requireTeamId(params.id);
  const body = await readJsonBody(request);
  return json({ term: await addGlossaryTerm(pool, params.id, user, { term: body.term, note: body.note }) }, { status: 201 });
}

export async function removeTeamTerm({ user, params, pool }: AppRouteInput<TermParams>): Promise<Response> {
  if (!isUuid(params.id) || !isUuid(params.termId)) throw notFound("Não encontrei esse termo.");
  await removeGlossaryTerm(pool, params.id, params.termId, user);
  return json({ ok: true });
}

export async function listTeamsForApp({ user, pool }: AppRouteInput<Record<string, string>>): Promise<Response> {
  const teams = await listTeamsForAdmin(pool, user);
  return json({
    teams: teams.map((team) => ({ id: team.id, name: team.name, isPublic: team.isPublic, memberCount: team.members.length, meetingCount: team.meetingCount })),
  });
}

export async function loadTeamPage({ user, params, pool }: AppRouteInput<TeamParams>): Promise<Response> {
  requireTeamId(params.id);
  const viewerIsAdmin = isAdmin(user.email);
  const team = await loadFolderForViewer(pool, params.id, user.id, viewerIsAdmin);
  if (!team) throw notFound("Não encontrei esse time entre os que você vê.");
  const [members, glossary] = await Promise.all([listFolderMembers(pool, team.id), listTeamGlossary(pool, team.id, user)]);
  return json({
    team: { id: team.id, name: team.name, isPublic: team.isPublic, isMember: team.isMember, meetingCount: team.meetingCount },
    viewerId: user.id,
    viewerIsAdmin,
    canEditGlossary: team.isMember || viewerIsAdmin,
    glossaryLimits: { termChars: GLOSSARY_LIMITS.termChars, noteChars: GLOSSARY_LIMITS.noteChars },
    members: members.map((member) => ({ ...member, initials: initialsOf(member.name) })),
    glossary,
  });
}
