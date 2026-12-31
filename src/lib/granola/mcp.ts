import { LATEST_PROTOCOL_VERSION } from "@/lib/mcp/protocol";
import { type Fetcher, GRANOLA_MCP_URL, GranolaMeetingRefusal, GranolaRefusal, GranolaToolRefusal } from "./auth";

const CALL_TIMEOUT_MILLISECONDS = 60_000;
const UNKNOWN_TOOL_CODES = new Set([-32601, -32602]);
const PASSING_TOOL_ERROR = /rate.?limit|retry_after|too many requests|"retryable"\s*:\s*true|timed? ?out|temporar/i;
const PLAN_REFUSAL = /paid plan|upgrade|only (?:available|included) (?:on|in|for|to)|not (?:available|included) (?:on|in|for) (?:your|this|the)|requires? (?:a )?(?:paid|business|enterprise)|disabled by (?:your |the )?(?:admin|workspace)/i;

type RpcMessage = { id?: unknown; result?: unknown; error?: { code?: unknown; message?: unknown } };

type ToolResult = { content?: { type?: string; text?: string }[]; isError?: boolean };

type ToolErrorBody = Record<string, unknown> & { meetings?: unknown };

const TOOL_ERROR_DETAIL_CHARS = 300;

export type GranolaSession = {
  callTool(name: string, args: Record<string, unknown>): Promise<string>;
};

function messagesOf(body: string, contentType: string): RpcMessage[] {
  if (!contentType.includes("text/event-stream")) {
    const parsed: unknown = JSON.parse(body);
    return (Array.isArray(parsed) ? parsed : [parsed]) as RpcMessage[];
  }
  const messages: RpcMessage[] = [];
  for (const event of body.split(/\r?\n\r?\n/)) {
    const data = event
      .split(/\r?\n/)
      .filter((line) => line.startsWith("data:"))
      .map((line) => line.slice(5).trimStart())
      .join("\n");
    if (!data) continue;
    try {
      messages.push(JSON.parse(data) as RpcMessage);
    } catch {
      continue;
    }
  }
  return messages;
}

function toolErrorBody(text: string): ToolErrorBody | null {
  try {
    const parsed: unknown = JSON.parse(text);
    return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? (parsed as ToolErrorBody) : null;
  } catch {
    return null;
  }
}

function meetingErrorsIn(said: ToolErrorBody | null): string[] {
  const meetings: unknown[] = Array.isArray(said?.meetings) ? said.meetings : [];
  const errors = meetings.flatMap((meeting) => {
    const entry = meeting as { meeting_id?: unknown; error?: unknown } | null;
    return typeof entry?.error === "string" ? [`${String(entry.meeting_id ?? "")}: ${entry.error}`] : [];
  });
  return errors.length > 0 && errors.length === meetings.length ? errors : [];
}

function toolErrorDetail(text: string, said: ToolErrorBody | null): string {
  if (!said) return text;
  return JSON.stringify(Object.fromEntries(Object.entries(said).filter(([key]) => key !== "content_advisory")));
}

export function openGranolaSession(accessToken: () => Promise<string>, onUnauthorized: () => Promise<void>, fetcher: Fetcher = fetch): GranolaSession {
  let sessionId: string | null = null;
  let nextId = 1;

  async function post(payload: Record<string, unknown>, retried = false): Promise<{ response: Response; body: string }> {
    const headers: Record<string, string> = {
      authorization: `Bearer ${await accessToken()}`,
      "content-type": "application/json",
      accept: "application/json, text/event-stream",
      "mcp-protocol-version": LATEST_PROTOCOL_VERSION,
    };
    if (sessionId) headers["mcp-session-id"] = sessionId;
    let response: Response;
    try {
      response = await fetcher(GRANOLA_MCP_URL, {
        method: "POST",
        headers,
        body: JSON.stringify({ jsonrpc: "2.0", ...payload }),
        cache: "no-store",
        signal: AbortSignal.timeout(CALL_TIMEOUT_MILLISECONDS),
      });
    } catch {
      throw new GranolaRefusal("unavailable", "mcp-offline");
    }
    if (response.status === 401 && !retried) {
      await onUnauthorized();
      return post(payload, true);
    }
    if (response.status === 401 || response.status === 403) throw new GranolaRefusal("revoked", `mcp-${response.status}`);
    if (response.status === 404 && sessionId && !retried) {
      sessionId = null;
      await initialize();
      return post(payload, true);
    }
    if (!response.ok) throw new GranolaRefusal("unavailable", `mcp-${response.status}`);
    return { response, body: await response.text() };
  }

  async function request(method: string, params: Record<string, unknown>): Promise<unknown> {
    const id = nextId++;
    const { response, body } = await post({ id, method, params });
    const reply = messagesOf(body, response.headers.get("content-type") ?? "").find((message) => message.id === id);
    if (!reply) throw new GranolaRefusal("unavailable", `mcp-no-reply-${method}`);
    if (reply.error) {
      if (method === "tools/call" && UNKNOWN_TOOL_CODES.has(Number(reply.error.code))) throw new GranolaToolRefusal(`mcp-error-${method}: ${String(reply.error.message ?? "").slice(0, 200)}`, true);
      throw new GranolaRefusal("unavailable", `mcp-error-${method}`);
    }
    return reply.result;
  }

  let ready: Promise<void> | null = null;

  async function initialize(): Promise<void> {
    const id = nextId++;
    const { response } = await post({
      id,
      method: "initialize",
      params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: "aveia", version: "1" } },
    });
    sessionId = response.headers.get("mcp-session-id");
    await post({ method: "notifications/initialized" });
  }

  return {
    async callTool(name, args) {
      ready ??= initialize().catch((error: unknown) => {
        ready = null;
        throw error;
      });
      await ready;
      const result = (await request("tools/call", { name, arguments: args })) as ToolResult;
      const text = (result?.content ?? [])
        .filter((piece) => piece.type === "text" && typeof piece.text === "string")
        .map((piece) => piece.text)
        .join("\n");
      if (result?.isError) {
        const said = toolErrorBody(text);
        const detail = `tool-${name}: ${toolErrorDetail(text, said).slice(0, TOOL_ERROR_DETAIL_CHARS)}`;
        if (PASSING_TOOL_ERROR.test(text)) throw new GranolaRefusal("unavailable", detail);
        if (PLAN_REFUSAL.test(text)) throw new GranolaToolRefusal(detail, true);
        const meetingErrors = meetingErrorsIn(said);
        if (meetingErrors.length > 0) throw new GranolaMeetingRefusal(`tool-${name}: ${meetingErrors.join("; ").slice(0, TOOL_ERROR_DETAIL_CHARS)}`);
        throw new GranolaToolRefusal(detail, false);
      }
      return text;
    },
  };
}
