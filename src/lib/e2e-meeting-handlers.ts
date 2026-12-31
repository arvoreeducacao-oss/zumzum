import { oneMeetingPerCallOn } from "./config";
import { badRequest, notFound } from "./errors";
import { isUuid, json, readJsonBody, type AppRouteInput, type ExtRouteInput } from "./http";
import { requireEndToEnd } from "./e2e-keys";
import { isSealedText, MAX_SEALED_HEADS, MAX_SEALED_HEADS_WITH_TASKS, parseHeadIds, parseLinkWraps, parseMinute, parseSealedFields, parseTeamWraps, parseWraps, readSealedHeads, readSealedMeeting, saveTranscriptBlock, sealMeeting } from "./e2e-meetings";
import { listPendingWraps } from "./e2e-sharing";
import { createTeamKey, listTeamsForKeys, parseReleases, parseTeamKeyCreation, releaseTeamKey } from "./e2e-teams";
import { readMeetingAs } from "./meetings";
import { announceSummaryReady, awaitsFirstSummary } from "./phone-notices";
import { DELIVERY_BODY_BYTES, finishSealedCapture, ownRecordingStep, parseDelivery, pendingSealedDeliveries, pendingSealedMerges, saveSealedDelivery, saveSealedMerge, sealedCaptureStep, settleMerges, sharedCallStep } from "./sealed-capture";
import { meetingSpeakerTurns, parseTurnSpan } from "./speaker-turns";

const SEAL_BODY_BYTES = 1024 * 1024;

export async function readSealed({ user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const found = await readMeetingAs(pool, params.id, user);
  const sealed = found ? await readSealedMeeting(pool, params.id, user.id, found.access) : null;
  if (!sealed) throw notFound("Não encontrei essa reunião.");
  return json({ meeting: sealed });
}

export async function saveSealed({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const body = (await readJsonBody(request, SEAL_BODY_BYTES)) as { fields?: unknown; wraps?: unknown; teamWraps?: unknown; linkWraps?: unknown };
  const update = { fields: parseSealedFields(body.fields), wraps: parseWraps(body.wraps), teamWraps: parseTeamWraps(body.teamWraps), linkWraps: parseLinkWraps(body.linkWraps) };
  const firstSummary = update.fields.summary !== undefined && (await awaitsFirstSummary(pool, params.id));
  const saved = await sealMeeting(pool, params.id, user, update);
  if (firstSummary) void announceSummaryReady(pool, params.id);
  return json(saved);
}

export async function saveBlock({ request, user, pool, params }: AppRouteInput<{ id: string; minute: string }>): Promise<Response> {
  requireEndToEnd(user);
  const minute = parseMinute(params.minute);
  const body = (await readJsonBody(request)) as { sealed?: unknown };
  if (!isSealedText(body.sealed)) throw badRequest("O servidor só guarda transcrição cifrada no app.", "not-sealed");
  await saveTranscriptBlock(pool, params.id, user, minute, body.sealed);
  return json({ minute });
}

export async function readPendingWraps({ user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  return json({ items: await listPendingWraps(pool, user.id) });
}

export async function readSealedList({ request, user, pool }: AppRouteInput<unknown>): Promise<Response> {
  requireEndToEnd(user);
  const query = new URL(request.url).searchParams;
  const withTasks = query.getAll("with").includes("tasks");
  const withSummary = query.getAll("with").includes("summary");
  const ids = parseHeadIds(query.getAll("ids"), withTasks || withSummary ? MAX_SEALED_HEADS_WITH_TASKS : MAX_SEALED_HEADS);
  const heads = await readSealedHeads(pool, ids, user.id, withTasks, withSummary);
  const allowed = await Promise.all(heads.map(async (head) => (await readMeetingAs(pool, head.id, user))?.access.canRead === true));
  return json({ meetings: heads.filter((_, index) => allowed[index]) });
}

export async function readTeamKeys({ user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  return json({ teams: await listTeamsForKeys(pool, user) });
}

export async function saveTeamKey({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  if (!isUuid(params.id)) throw notFound("Não encontrei esse time.");
  return json(await createTeamKey(pool, params.id, user, parseTeamKeyCreation(await readJsonBody(request))));
}

export async function saveTeamReleases({ request, user, pool, params }: AppRouteInput<{ id: string; version: string }>): Promise<Response> {
  requireEndToEnd(user);
  if (!isUuid(params.id)) throw notFound("Não encontrei esse time.");
  const version = /^\d{1,6}$/.test(params.version) ? Number(params.version) : Number.NaN;
  if (!Number.isInteger(version) || version < 1) throw notFound("Não encontrei essa chave do time.");
  const body = (await readJsonBody(request)) as { releaserKeyVersion?: unknown; releases?: unknown };
  if (typeof body.releaserKeyVersion !== "number" || !Number.isInteger(body.releaserKeyVersion) || body.releaserKeyVersion < 1) {
    throw badRequest("Informe a versão da sua chave.", "invalid-releases");
  }
  return json(await releaseTeamKey(pool, params.id, version, user, body.releaserKeyVersion, parseReleases(body.releases)));
}

export async function stepSealedCapture({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const body = (await readJsonBody(request)) as { heldTab?: unknown; done?: unknown; oneMeeting?: unknown; ownMeeting?: unknown; sharedCall?: unknown; delivering?: unknown };
  if (body.done === true) return json(await finishSealedCapture(pool, params.id, user.id));
  if (body.sharedCall === true) return json(await sharedCallStep(pool, params.id, user.id, { heldTab: body.heldTab === true, delivering: body.delivering === true }));
  if (!oneMeetingPerCallOn() && body.ownMeeting !== true) return json(await ownRecordingStep(pool, params.id, user.id));
  return json(await sealedCaptureStep(pool, params.id, user.id, body.heldTab === true, new Date(), body.oneMeeting === true));
}

export async function readSpeakerTurns({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const span = parseTurnSpan(new URL(request.url).searchParams);
  return json({ turns: await meetingSpeakerTurns(pool, params.id, user, span) });
}

export async function saveCaptureMerge({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const delivery = parseDelivery(await readJsonBody(request, DELIVERY_BODY_BYTES));
  await saveSealedMerge(pool, params.id, user.id, delivery);
  return json({ meetingId: delivery.meetingId });
}

export async function importedCaptureMerges({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const body = (await readJsonBody(request)) as { imported?: unknown; refused?: unknown };
  const ids = (value: unknown) => (Array.isArray(value) ? value.filter((id): id is string => typeof id === "string" && id.length > 0 && id.length <= 64).slice(0, 50) : []);
  const imported = ids(body.imported);
  const refused = ids(body.refused).filter((id) => !imported.includes(id));
  if (imported.length === 0 && refused.length === 0) throw badRequest("Informe as gravações que entraram nesta reunião.", "invalid-merges");
  return json(await settleMerges(pool, params.id, user.id, imported, refused));
}

export async function saveCaptureDelivery({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const delivery = parseDelivery(await readJsonBody(request, DELIVERY_BODY_BYTES));
  await saveSealedDelivery(pool, params.id, user.id, delivery);
  return json({ meetingId: delivery.meetingId });
}

export async function readCaptureDeliveries({ user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  return json({ deliveries: await pendingSealedDeliveries(pool, user.id), merges: await pendingSealedMerges(pool, user.id) });
}
