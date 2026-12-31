import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import type { Pool } from "pg";
import { finishConnectorToken } from "../connectors";
import type { Db } from "../db";
import { createDeviceToken } from "../users";
import { identifyRedirect, type OAuthClient, verifyClientId } from "./clients";

export const AUTHORIZATION_CODE_SECONDS = 60;

export type AuthorizationRequest = {
  clientId: string;
  client: OAuthClient;
  redirectUri: string;
  codeChallenge: string;
  state: string | null;
  resource: string | null;
};

export type TokenOutcome = { status: 200 | 400; body: Record<string, unknown> };

type RedeemedCode = { userId: string; clientName: string; redirectUri: string; codeChallenge: string; connectorRequestId: string | null };

const CODE_CHALLENGE_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const CODE_VERIFIER_PATTERN = /^[A-Za-z0-9._~-]{43,128}$/;
const MAX_STATE_CHARS = 1024;

export function parseAuthorizationRequest(
  params: URLSearchParams,
  key: Buffer | null,
  expectedResource: string,
): AuthorizationRequest | null {
  if (params.get("response_type") !== "code") return null;
  const clientId = params.get("client_id");
  const client = verifyClientId(clientId, key);
  if (!clientId || !client) return null;
  const redirectUri = params.get("redirect_uri");
  if (!redirectUri || !client.redirectUris.includes(redirectUri)) return null;
  const codeChallenge = params.get("code_challenge");
  if (!codeChallenge || !CODE_CHALLENGE_PATTERN.test(codeChallenge) || params.get("code_challenge_method") !== "S256") return null;
  const state = params.get("state");
  if (state !== null && state.length > MAX_STATE_CHARS) return null;
  const resource = params.get("resource");
  if (resource !== null && resource !== expectedResource) return null;
  return { clientId, client, redirectUri, codeChallenge, state, resource };
}

export function hashAuthorizationCode(code: string): string {
  return createHash("sha256").update(code).digest("hex");
}

export function matchesCodeChallenge(verifier: string, challenge: string): boolean {
  if (!CODE_VERIFIER_PATTERN.test(verifier)) return false;
  const computed = Buffer.from(createHash("sha256").update(verifier).digest("base64url"));
  const expected = Buffer.from(challenge);
  return computed.length === expected.length && timingSafeEqual(computed, expected);
}

export function redirectWith(redirectUri: string, values: Record<string, string | null>): string {
  const url = new URL(redirectUri);
  for (const [name, value] of Object.entries(values)) {
    if (value !== null) url.searchParams.set(name, value);
  }
  return url.toString();
}

export async function issueAuthorizationCode(
  db: Db,
  userId: string,
  request: AuthorizationRequest,
  nowMillis: number,
): Promise<string> {
  const now = new Date(nowMillis);
  await db.query(`DELETE FROM oauth_codes WHERE expires_at < $1`, [now]);
  const code = randomBytes(32).toString("base64url");
  await db.query(
    `INSERT INTO oauth_codes (code_hash, user_id, client_name, redirect_uri, code_challenge, expires_at)
     VALUES ($1, $2, $3, $4, $5, $6)`,
    [
      hashAuthorizationCode(code),
      userId,
      request.client.name,
      request.redirectUri,
      request.codeChallenge,
      new Date(nowMillis + AUTHORIZATION_CODE_SECONDS * 1000),
    ],
  );
  return code;
}

async function redeemAuthorizationCode(db: Db, code: string, nowMillis: number): Promise<RedeemedCode | null> {
  const result = await db.query<{ user_id: string; client_name: string; redirect_uri: string; code_challenge: string; connector_request_id: string | null }>(
    `UPDATE oauth_codes SET used_at = $2
     WHERE code_hash = $1 AND used_at IS NULL AND expires_at > $2
     RETURNING user_id, client_name, redirect_uri, code_challenge, connector_request_id`,
    [hashAuthorizationCode(code), new Date(nowMillis)],
  );
  const row = result.rows[0];
  if (!row) return null;
  return { userId: row.user_id, clientName: row.client_name, redirectUri: row.redirect_uri, codeChallenge: row.code_challenge, connectorRequestId: row.connector_request_id };
}

function tokenError(error: string, description: string): TokenOutcome {
  return { status: 400, body: { error, error_description: description } };
}

export function describeOAuthClient(redirectUri: string): string {
  const { name, host } = identifyRedirect(redirectUri);
  return name === host ? host : `${name} · ${host}`;
}

export async function exchangeAuthorizationCode(
  db: Pool,
  params: URLSearchParams,
  key: Buffer,
  expectedResource: string,
  nowMillis: number,
): Promise<TokenOutcome> {
  if (params.get("grant_type") !== "authorization_code") {
    return tokenError("unsupported_grant_type", "O ZumZum só troca authorization_code.");
  }
  const client = verifyClientId(params.get("client_id"), key);
  if (!client) return tokenError("invalid_client", "O app não está registrado neste ZumZum.");
  const code = params.get("code");
  const redirectUri = params.get("redirect_uri");
  const verifier = params.get("code_verifier");
  if (!code || !redirectUri || !verifier) {
    return tokenError("invalid_request", "Faltou code, redirect_uri ou code_verifier.");
  }
  const resource = params.get("resource");
  if (resource !== null && resource !== expectedResource) {
    return tokenError("invalid_target", "Este ZumZum só entrega chave para o próprio MCP.");
  }
  const redeemed = await redeemAuthorizationCode(db, code, nowMillis);
  if (
    !redeemed ||
    redeemed.redirectUri !== redirectUri ||
    redeemed.clientName !== client.name ||
    !client.redirectUris.includes(redirectUri) ||
    !matchesCodeChallenge(verifier, redeemed.codeChallenge)
  ) {
    return tokenError("invalid_grant", "O código não vale: venceu, já foi usado ou não é deste app.");
  }
  if (redeemed.connectorRequestId !== null) {
    const token = await finishConnectorToken(db, redeemed.connectorRequestId, redirectUri);
    if (!token) return tokenError("invalid_grant", "O código não vale: venceu, já foi usado ou não é deste app.");
    return { status: 200, body: { access_token: token, token_type: "Bearer" } };
  }
  const created = await createDeviceToken(db, redeemed.userId, identifyRedirect(redirectUri).name, "mcp", describeOAuthClient(redirectUri));
  return { status: 200, body: { access_token: created.token, token_type: "Bearer" } };
}
