import { publicBaseUrl } from "../config";
import { wantsConnector } from "../connectors";
import { getPool } from "../db";
import { HttpError } from "../errors";
import { appRoute, json, readBodyBytes } from "../http";
import { oauthClientKey, registerClient } from "./clients";
import { exchangeAuthorizationCode, issueAuthorizationCode, parseAuthorizationRequest, redirectWith } from "./codes";
import { AUTHORIZE_PATH, authorizationServerMetadata, bearerChallenge, MCP_PATH, protectedResourceMetadata } from "./metadata";

const SMALL_BODY_BYTES = 16 * 1024;

function notFound(): Response {
  return json({ error: "not-found" }, { status: 404 });
}

function seeOther(location: string): Response {
  return new Response(null, { status: 303, headers: { location, "cache-control": "no-store" } });
}

async function readSmallBody(request: Request): Promise<string | Response> {
  try {
    return new TextDecoder().decode(await readBodyBytes(request, SMALL_BODY_BYTES));
  } catch (error) {
    if (error instanceof HttpError) return json({ error: error.code, message: error.message }, { status: error.status });
    throw error;
  }
}

export function mcpResource(request: Request): string {
  return `${publicBaseUrl(request)}${MCP_PATH}`;
}

export function mcpBearerChallenge(request: Request): string {
  return bearerChallenge(oauthClientKey() ? publicBaseUrl(request) : null);
}

export function protectedResourceResponse(request: Request): Response {
  if (!oauthClientKey()) return notFound();
  return json(protectedResourceMetadata(publicBaseUrl(request)));
}

export function authorizationServerResponse(request: Request): Response {
  if (!oauthClientKey()) return notFound();
  return json(authorizationServerMetadata(publicBaseUrl(request)));
}

export async function handleClientRegistration(request: Request): Promise<Response> {
  const key = oauthClientKey();
  if (!key) return notFound();
  const body = await readSmallBody(request);
  if (body instanceof Response) return body;
  let metadata: unknown;
  try {
    metadata = JSON.parse(body);
  } catch {
    return json({ error: "invalid_client_metadata", error_description: "O corpo não é um JSON válido." }, { status: 400 });
  }
  const outcome = registerClient(metadata, key, Date.now());
  return json(outcome.body, { status: outcome.status });
}

export async function handleTokenRequest(request: Request): Promise<Response> {
  const key = oauthClientKey();
  if (!key) return notFound();
  const body = await readSmallBody(request);
  if (body instanceof Response) return body;
  if (!(request.headers.get("content-type") ?? "").startsWith("application/x-www-form-urlencoded")) {
    return json(
      { error: "invalid_request", error_description: "Mande o pedido como application/x-www-form-urlencoded." },
      { status: 400 },
    );
  }
  try {
    const outcome = await exchangeAuthorizationCode(getPool(), new URLSearchParams(body), key, mcpResource(request), Date.now());
    return json(outcome.body, { status: outcome.status });
  } catch (error) {
    console.error("[aveia] erro inesperado na troca de código", error);
    return json({ error: "server_error", error_description: "Não consegui terminar agora. Tente de novo." }, { status: 500 });
  }
}

export const handleAuthorizationDecision = appRoute(async ({ request, user, pool }) => {
  const body = await readSmallBody(request);
  if (body instanceof Response) return body;
  const form = new URLSearchParams(body);
  const authorization = parseAuthorizationRequest(form, oauthClientKey(), mcpResource(request));
  if (!authorization) return seeOther(`${publicBaseUrl(request)}${AUTHORIZE_PATH}`);
  if (form.get("decision") !== "allow") {
    return seeOther(redirectWith(authorization.redirectUri, { error: "access_denied", state: authorization.state }));
  }
  if (wantsConnector(user, authorization.redirectUri)) {
    return seeOther(`${publicBaseUrl(request)}${AUTHORIZE_PATH}?${new URLSearchParams(form).toString()}`);
  }
  const code = await issueAuthorizationCode(pool, user.id, authorization, Date.now());
  return seeOther(redirectWith(authorization.redirectUri, { code, state: authorization.state }));
});
