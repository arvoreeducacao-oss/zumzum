import type { Pool } from "pg";
import type { User } from "./users";
import { badRequest, forbidden, HttpError, notFound } from "./errors";
import { json, readJsonBody, type AppRouteInput } from "./http";
import { normalizeEmail } from "./identity";
import { addMeetingParticipant, MAX_ADDED_PARTICIPANTS, noteParticipants, removeMeetingParticipant, type NoteParticipant } from "./meeting-participants";
import { listSpeakers, type MeetingForViewer } from "./meetings";
import { requireOwnedMeeting } from "./route-helpers";
import { refuseSealed } from "./sealed-guard";

type MeetingParams = { id: string };

const NAME_LIMIT = 120;

function cleanName(raw: unknown): string {
  if (typeof raw !== "string") return "";
  return raw.replace(/[\u0000-\u001f<>]/g, "").replace(/\s+/g, " ").trim().slice(0, NAME_LIMIT);
}

function nameFromEmail(email: string): string {
  const local = email.split("@")[0] ?? "";
  return local
    .split(/[._+-]+/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(" ");
}

async function knownName(pool: Pool, email: string): Promise<string> {
  const found = await pool.query<{ name: string }>(
    `SELECT name FROM users WHERE lower(email) = $1 AND name <> ''
     UNION ALL
     SELECT name FROM directory_people WHERE email = $1 AND name <> ''
     LIMIT 1`,
    [email],
  );
  return cleanName(found.rows[0]?.name);
}

async function listedFor(pool: Pool, found: MeetingForViewer, user: User): Promise<NoteParticipant[]> {
  const { meeting } = found;
  return noteParticipants(
    pool,
    { id: meeting.id, speakers: await listSpeakers(pool, meeting.id), ownerId: meeting.ownerId, ownerName: meeting.ownerName, ownerEmail: user.email, ownerAvatarUrl: meeting.ownerAvatarUrl },
    { id: user.id, email: user.email },
    true,
  );
}

async function editableMeeting(pool: Pool, id: string, user: User): Promise<MeetingForViewer> {
  const found = await requireOwnedMeeting(pool, id, user);
  if (!found.access.canEdit) throw forbidden("Tire a reunião da lixeira antes de mudar.");
  return found;
}

function alreadyListed(): HttpError {
  return new HttpError(409, "already-listed", "Essa pessoa já está na lista.");
}

export async function addParticipant({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const found = await editableMeeting(pool, params.id, user);
  await refuseSealed(pool, params.id);
  const body = await readJsonBody(request);
  const email = normalizeEmail(typeof body.email === "string" ? body.email : null);
  if (!email) throw badRequest("Escreva um e-mail válido.", "invalid-email");
  const name = (await knownName(pool, email)) || cleanName(body.name) || nameFromEmail(email);
  const listed = await listedFor(pool, found, user);
  if (listed.some((person) => person.email === email || (!person.email && person.name.trim().toLowerCase() === name.toLowerCase()))) throw alreadyListed();
  const outcome = await addMeetingParticipant(pool, found.meeting.id, { email, name }, user.id);
  if (outcome === "full") throw badRequest(`A lista aceita até ${MAX_ADDED_PARTICIPANTS} pessoas adicionadas.`, "too-many-participants");
  if (outcome === "already") throw alreadyListed();
  const participant = (await listedFor(pool, found, user)).find((person) => person.added && person.email === email);
  if (!participant) throw alreadyListed();
  return json({ participant }, { status: 201 });
}

export async function removeParticipant({ request, user, params, pool }: AppRouteInput<MeetingParams>): Promise<Response> {
  const found = await editableMeeting(pool, params.id, user);
  await refuseSealed(pool, params.id);
  const body = await readJsonBody(request);
  const email = normalizeEmail(typeof body.email === "string" ? body.email : null);
  if (!email) throw badRequest("Escreva um e-mail válido.", "invalid-email");
  if (!(await removeMeetingParticipant(pool, found.meeting.id, email))) throw notFound("Essa pessoa não foi adicionada a esta reunião.");
  return json({ ok: true });
}
