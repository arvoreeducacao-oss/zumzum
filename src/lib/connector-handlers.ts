import {
  approveConnectorRequest,
  createConnectorRequest,
  denyConnectorRequest,
  issueConnectorCode,
  listConnectors,
  listWaitingRequests,
  parseApproval,
  parseBrowserKey,
  readConnectorRequestStatus,
  wantsConnector,
} from "./connectors";
import { connectorRelay, parseRelayToolResult } from "./connector-relay";
import { requireEndToEnd } from "./e2e-keys";
import { badRequest, notFound } from "./errors";
import { isUuid, json, readJsonBody, type AppRouteInput } from "./http";
import { oauthClientKey } from "./oauth/clients";
import { parseAuthorizationRequest } from "./oauth/codes";
import { mcpResource } from "./oauth/http";

type NoParams = Record<string, string>;

const AUTHORIZATION_FIELDS = ["response_type", "client_id", "redirect_uri", "code_challenge", "code_challenge_method", "state", "resource"];

function checkedId(id: string): string {
  if (!isUuid(id)) throw notFound("Não encontrei esse pedido.");
  return id.toLowerCase();
}

export async function startConnectorRequest({ request, user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  const body = await readJsonBody(request);
  const params = new URLSearchParams();
  const given = (body.authorization ?? {}) as Record<string, unknown>;
  for (const name of AUTHORIZATION_FIELDS) {
    const value = given[name];
    if (typeof value === "string") params.set(name, value);
  }
  const authorization = parseAuthorizationRequest(params, oauthClientKey(), mcpResource(request));
  if (!authorization) throw badRequest("O pedido de conexão não vale. Volte ao Pólen e conecte de novo.", "invalid-authorization");
  if (!wantsConnector(user, authorization.redirectUri)) throw badRequest("Este pedido não usa a aprovação pelo app.", "not-connector");
  const created = await createConnectorRequest(pool, user, authorization, parseBrowserKey(body.browserKey), Date.now());
  return json(created, { status: 201 });
}

export async function readConnectorRequest({ user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  return json({ status: await readConnectorRequestStatus(pool, user.id, checkedId(params.id), Date.now()) });
}

export async function finishConnectorRequest({ user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  return json(await issueConnectorCode(pool, user.id, checkedId(params.id), Date.now()));
}

export async function readConnectorsForApp({ user, pool }: AppRouteInput<NoParams>): Promise<Response> {
  requireEndToEnd(user);
  const now = Date.now();
  return json({ connectors: await listConnectors(pool, user.id, now), requests: await listWaitingRequests(pool, user.id, now) });
}

export async function answerConnectorRequest({ request, user, pool, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  const id = checkedId(params.id);
  const body = await readJsonBody(request);
  if (body.decision === "deny") {
    await denyConnectorRequest(pool, user.id, id);
    return json({ denied: true });
  }
  if (body.decision !== "allow") throw badRequest("Responda allow ou deny.", "invalid-decision");
  return json(await approveConnectorRequest(pool, user.id, id, parseApproval(body), Date.now()));
}

const RELAY_ANSWER_BYTES = 4 * 1024 * 1024;

export async function nextRelayJob({ request, user }: AppRouteInput<NoParams>): Promise<Response> {
  requireEndToEnd(user);
  const job = await connectorRelay().next(user.id, undefined, request.signal);
  if (!job) return new Response(null, { status: 204, headers: { "cache-control": "no-store" } });
  return json({ job });
}

export async function answerRelayJob({ request, user, params }: AppRouteInput<{ id: string }>): Promise<Response> {
  requireEndToEnd(user);
  if (!isUuid(params.id)) throw notFound("Não encontrei esse pedido.");
  const body = await readJsonBody(request, RELAY_ANSWER_BYTES);
  const result = parseRelayToolResult(body.result);
  if (!result) throw badRequest("A resposta do app não veio no formato esperado.", "invalid-relay-answer");
  if (!connectorRelay().answer(user.id, params.id.toLowerCase(), result)) throw notFound("Esse pedido já venceu.");
  return json({ delivered: true });
}
