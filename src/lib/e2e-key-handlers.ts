import { badRequest, notFound } from "./errors";
import { json, readJsonBody, type AppRouteInput, type ExtRouteInput } from "./http";
import {
  burnRecoveryWrap,
  listRecoveryWraps,
  loadOwnKey,
  parseKeyRegistration,
  parseLookupEmails,
  parseRecoveryWraps,
  parseWrapDigest,
  publicKeysFor,
  registerKey,
  replaceRecoveryWraps,
  requireEndToEnd,
} from "./e2e-keys";

export async function readOwnKey({ user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  const key = await loadOwnKey(pool, user.id);
  if (!key) throw notFound("Esta conta ainda não tem chave.");
  return json({ key });
}

export async function saveOwnKey({ request, user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  const registration = parseKeyRegistration(await readJsonBody(request));
  return json({ key: await registerKey(pool, user, registration) });
}

export async function readRecoveryWraps({ user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  const found = await listRecoveryWraps(pool, user.id);
  if (!found) throw notFound("Esta conta ainda não tem chave.");
  return json(found);
}

export async function saveRecoveryWraps({ request, user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  const body = (await readJsonBody(request)) as { version?: unknown; recoveryWraps?: unknown };
  if (typeof body?.version !== "number" || !Number.isInteger(body.version) || body.version < 1) throw badRequest("Informe a versão da chave.", "invalid-version");
  const slots = await replaceRecoveryWraps(pool, user.id, body.version, parseRecoveryWraps(body.recoveryWraps));
  return json({ version: body.version, recoverySlots: slots });
}

export async function spendRecoveryWrap({ request, user, pool, params }: AppRouteInput<{ slot: string }>): Promise<Response> {
  requireEndToEnd(user);
  const slot = /^\d$/.test(params.slot) ? Number(params.slot) : Number.NaN;
  const digest = parseWrapDigest(new URL(request.url).searchParams.get("wrap"));
  if (!digest) throw badRequest("Informe o resumo do código usado.", "invalid-wrap");
  if (!(await burnRecoveryWrap(pool, user.id, slot, digest))) throw notFound("Esse código de recuperação já foi usado ou trocado.");
  return json({ used: slot });
}

export async function readPeopleKeys({ request, user, pool }: ExtRouteInput): Promise<Response> {
  requireEndToEnd(user);
  const emails = parseLookupEmails(new URL(request.url).searchParams.getAll("email"));
  return json({ people: await publicKeysFor(pool, emails) });
}
