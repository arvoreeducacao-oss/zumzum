import type { Pool } from "pg";
import { allowedDomains, configuredPublicUrl, LIMITS, primaryPublicUrl, publicOrigins } from "../config";
import { connectorRelay } from "../connector-relay";
import { connectorOfToken, type RelayConnector } from "../connectors";
import { getPool } from "../db";
import { HttpError } from "../errors";
import { json, readBodyBytes } from "../http";
import { mcpBearerChallenge } from "../oauth/http";
import { resolveDevice, type User } from "../users";
import { endToEndFor } from "../e2e-keys";
import { handleMcpPayload, JSON_RPC_ERRORS, PreparedToolResult, rpcError } from "./protocol";
import { callTool, hasTool, listTools, type ToolCaller, type ToolContext } from "./tools";

type McpCaller = { user: User; via: ToolCaller; connector: RelayConnector | null };

function isOwnOrigin(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (!origin) return true;
  let parsed: URL;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }
  if (configuredPublicUrl()) return publicOrigins().includes(parsed.origin);
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  return Boolean(host) && parsed.host === host;
}

export async function resolveMcpCaller(pool: Pool, headers: Headers): Promise<McpCaller | null> {
  const domains = allowedDomains();
  const assistant = await resolveDevice(pool, headers, domains, "mcp");
  if (assistant) {
    const connector = await connectorOfToken(pool, assistant.tokenId);
    return { user: assistant.user, via: connector ? "connector" : "assistant", connector };
  }
  const app = await resolveDevice(pool, headers, domains, "app");
  return app ? { user: app.user, via: "app", connector: null } : null;
}

async function runToolFor(caller: McpCaller, context: ToolContext, name: string, args: Record<string, unknown>): Promise<unknown> {
  if (caller.connector && endToEndFor(caller.user)) {
    const message = JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: args } });
    const relayed = await connectorRelay().relay(caller.user.id, caller.connector, message);
    if (relayed) return new PreparedToolResult(relayed);
  }
  return callTool(context, name, args);
}

export async function handleMcpPost(request: Request): Promise<Response> {
  try {
    if (!isOwnOrigin(request)) {
      return json({ error: "cross-site", message: "Requisição vinda de outro site." }, { status: 403 });
    }
    const pool = getPool();
    const caller = await resolveMcpCaller(pool, request.headers);
    if (!caller) {
      return json(
        { error: "unauthenticated", message: "Token do assistente ausente, inválido ou revogado. Gere um em Conectar um assistente." },
        { status: 401, headers: { "www-authenticate": mcpBearerChallenge(request) } },
      );
    }
    const bytes = await readBodyBytes(request, LIMITS.mcpBodyBytes);
    let payload: unknown;
    try {
      payload = JSON.parse(new TextDecoder().decode(bytes));
    } catch {
      return json(rpcError(null, JSON_RPC_ERRORS.parse, "O corpo não é um JSON válido."), { status: 400 });
    }
    const context: ToolContext = { pool, user: caller.user, baseUrl: primaryPublicUrl(request), via: caller.via };
    const result = await handleMcpPayload(
      payload,
      { listTools, hasTool, callTool: (name, args) => runToolFor(caller, context, name, args) },
      LIMITS.mcpBatchMessages,
    );
    if (result.body === null) return new Response(null, { status: result.status, headers: { "cache-control": "no-store" } });
    return json(result.body, { status: result.status });
  } catch (error) {
    if (error instanceof HttpError) {
      return json({ error: error.code, message: error.message }, { status: error.status });
    }
    console.error("[aveia] erro inesperado no MCP", error);
    return json(rpcError(null, JSON_RPC_ERRORS.internal, "Não consegui terminar agora. Tente de novo."), { status: 500 });
  }
}

export function mcpMethodNotAllowed(): Response {
  return json(
    { error: "method-not-allowed", message: "Este endereço só aceita POST. Não há stream nem sessão." },
    { status: 405, headers: { allow: "POST" } },
  );
}
