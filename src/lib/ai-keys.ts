import { parseSealKey, seal, unseal } from "./calendar/seal";
import type { Db } from "./db";
import { badRequest, HttpError } from "./errors";

type Env = Record<string, string | undefined>;

export const ANTHROPIC_CONSOLE_URL = "https://console.anthropic.com/settings/keys";
const ANTHROPIC_MESSAGES_URL = "https://api.anthropic.com/v1/messages";
const ANTHROPIC_VERSION = "2023-06-01";
const VERIFY_MODEL = "claude-sonnet-5-5";
const VERIFY_TIMEOUT_MILLISECONDS = 15_000;
const KEY_SHAPE = /^sk-ant-[A-Za-z0-9_-]{20,300}$/;
const SUFFIX_CHARS = 4;

export type AiKeyFailure = "invalid" | "workspace" | "credits" | "permission" | "rate-limit" | "unavailable";

export const AI_KEY_FAILURES: Record<AiKeyFailure, string> = {
  invalid: "A Anthropic recusou a chave. Ela pode ter sido apagada no console.",
  workspace: "Essa chave foi criada fora de um workspace, e a Anthropic recusa chave assim. No console, crie a chave dentro de um workspace.",
  credits: "A Anthropic respondeu que os créditos da sua conta acabaram.",
  permission: "A Anthropic disse que essa chave não pode usar o Claude Sonnet.",
  "rate-limit": "A sua conta da Anthropic chegou no limite de uso.",
  unavailable: "A Anthropic não respondeu à sua chave.",
};

export type AiCredential = { userId: string; apiKey: string; sealed: string };

export type AiKeyState = "missing" | "ok" | "failed";

export type AiKeyStatus = {
  available: boolean;
  state: AiKeyState;
  suffix: string | null;
  savedAt: string | null;
  lastUsedAt: string | null;
  failedAt: string | null;
  failure: { code: AiKeyFailure; text: string } | null;
  failedNotes: number;
  showNotice: boolean;
  consoleUrl: string;
};

type AiKeyRow = {
  key_sealed: string;
  key_suffix: string;
  last_used_at: Date | null;
  failed_at: Date | null;
  failure_code: string | null;
  failed_notes: number;
  notice_dismissed_at: Date | null;
  created_at: Date;
  updated_at: Date;
};

export type ByokOutcome = { kind: "used" } | { kind: "failed"; failure: AiKeyFailure } | { kind: "absent" };

export function aiKeySealKey(env: Env = process.env): Buffer | null {
  return parseSealKey(env.AVEIA_TOKEN_KEY);
}

export function isAiKeyFailure(value: unknown): value is AiKeyFailure {
  return typeof value === "string" && value in AI_KEY_FAILURES;
}

export function classifyAnthropicFailure(statusCode: number | null | undefined, message: string | null | undefined): AiKeyFailure {
  const text = (message ?? "").toLowerCase();
  if (text.includes("credit")) return "credits";
  if (text.includes("workspace")) return "workspace";
  if (statusCode === 401) return "invalid";
  if (statusCode === 403) return "permission";
  if (statusCode === 404) return "permission";
  if (statusCode === 429) return "rate-limit";
  return "unavailable";
}

type ProviderAttempt = { credentialType?: unknown; success?: unknown; statusCode?: unknown; error?: unknown };

function providerAttempts(providerMetadata: unknown): ProviderAttempt[] {
  const gateway = (providerMetadata as { gateway?: { routing?: { modelAttempts?: unknown } } } | null | undefined)?.gateway;
  const modelAttempts = gateway?.routing?.modelAttempts;
  if (!Array.isArray(modelAttempts)) return [];
  return modelAttempts.flatMap((attempt) => {
    const list = (attempt as { providerAttempts?: unknown } | null)?.providerAttempts;
    return Array.isArray(list) ? (list as ProviderAttempt[]) : [];
  });
}

export function byokOutcome(providerMetadata: unknown): ByokOutcome {
  const byok = providerAttempts(providerMetadata).filter((attempt) => attempt.credentialType === "byok");
  if (byok.length === 0) return { kind: "absent" };
  if (byok.some((attempt) => attempt.success === true)) return { kind: "used" };
  const last = byok[byok.length - 1];
  const statusCode = typeof last?.statusCode === "number" ? last.statusCode : null;
  const error = typeof last?.error === "string" ? last.error : null;
  return { kind: "failed", failure: classifyAnthropicFailure(statusCode, error) };
}

export function byokProviderOptions(credential: AiCredential | null): { providerOptions?: { gateway: { byok: { anthropic: { apiKey: string }[] } } } } {
  if (!credential) return {};
  return { providerOptions: { gateway: { byok: { anthropic: [{ apiKey: credential.apiKey }] } } } };
}

export function keySuffix(key: string): string {
  return key.slice(-SUFFIX_CHARS);
}

export function normalizeAiKey(raw: unknown): string {
  if (typeof raw !== "string") throw badRequest("Cole a chave da Anthropic.", "ai-key-missing");
  const key = raw.trim();
  if (!key) throw badRequest("Cole a chave da Anthropic.", "ai-key-missing");
  if (!KEY_SHAPE.test(key)) throw badRequest("Essa não parece uma chave da Anthropic. Ela começa com sk-ant-.", "ai-key-shape");
  return key;
}

export function describeAiKey(row: AiKeyRow | null, available: boolean): AiKeyStatus {
  if (!row) {
    return {
      available,
      state: "missing",
      suffix: null,
      savedAt: null,
      lastUsedAt: null,
      failedAt: null,
      failure: null,
      failedNotes: 0,
      showNotice: false,
      consoleUrl: ANTHROPIC_CONSOLE_URL,
    };
  }
  const code = isAiKeyFailure(row.failure_code) ? row.failure_code : row.failed_at ? "unavailable" : null;
  const failed = row.failed_at !== null && code !== null;
  return {
    available,
    state: failed ? "failed" : "ok",
    suffix: row.key_suffix,
    savedAt: row.updated_at.toISOString(),
    lastUsedAt: row.last_used_at?.toISOString() ?? null,
    failedAt: row.failed_at?.toISOString() ?? null,
    failure: failed && code ? { code, text: AI_KEY_FAILURES[code] } : null,
    failedNotes: failed ? row.failed_notes : 0,
    showNotice: failed && (row.notice_dismissed_at === null || row.notice_dismissed_at < (row.failed_at as Date)),
    consoleUrl: ANTHROPIC_CONSOLE_URL,
  };
}

async function readRow(db: Db, userId: string): Promise<AiKeyRow | null> {
  const result = await db.query<AiKeyRow>(
    `SELECT key_sealed, key_suffix, last_used_at, failed_at, failure_code, failed_notes, notice_dismissed_at, created_at, updated_at
       FROM user_ai_keys WHERE user_id = $1`,
    [userId],
  );
  return result.rows[0] ?? null;
}

export async function loadAiKeyStatus(db: Db, userId: string, env: Env = process.env): Promise<AiKeyStatus> {
  return describeAiKey(await readRow(db, userId), aiKeySealKey(env) !== null);
}

export async function loadAiCredential(db: Db, userId: string, env: Env = process.env): Promise<AiCredential | null> {
  const sealKey = aiKeySealKey(env);
  if (!sealKey) return null;
  const row = await readRow(db, userId).catch((error) => {
    console.error("[aveia] não consegui ler a chave de IA da pessoa", error);
    return null;
  });
  if (!row) return null;
  const apiKey = unseal(row.key_sealed, sealKey);
  return apiKey ? { userId, apiKey, sealed: row.key_sealed } : null;
}

export type KeyVerifier = (key: string) => Promise<AiKeyFailure | null>;

export const verifyWithAnthropic: KeyVerifier = async (key) => {
  let response: Response;
  try {
    response = await fetch(ANTHROPIC_MESSAGES_URL, {
      method: "POST",
      headers: { "x-api-key": key, "anthropic-version": ANTHROPIC_VERSION, "content-type": "application/json" },
      body: JSON.stringify({ model: VERIFY_MODEL, max_tokens: 1, messages: [{ role: "user", content: "ok" }] }),
      cache: "no-store",
      signal: AbortSignal.timeout(VERIFY_TIMEOUT_MILLISECONDS),
    });
  } catch {
    return "unavailable";
  }
  if (response.ok || response.status === 429 || response.status === 529) return null;
  const body = (await response.json().catch(() => ({}))) as { error?: { message?: unknown } };
  const message = typeof body.error?.message === "string" ? body.error.message : null;
  return classifyAnthropicFailure(response.status, message);
};

export async function saveAiKey(db: Db, userId: string, raw: unknown, verify: KeyVerifier = verifyWithAnthropic, env: Env = process.env): Promise<AiKeyStatus> {
  const sealKey = aiKeySealKey(env);
  if (!sealKey) throw new HttpError(503, "ai-key-unavailable", "Guardar chave de IA ainda não está ligado neste servidor.");
  const key = normalizeAiKey(raw);
  const failure = await verify(key);
  if (failure === "unavailable") throw new HttpError(503, "ai-key-unverified", "Não consegui falar com a Anthropic agora. Tente de novo em alguns minutos.");
  if (failure) throw badRequest(AI_KEY_FAILURES[failure], `ai-key-${failure}`);
  await db.query(
    `INSERT INTO user_ai_keys (user_id, key_sealed, key_suffix)
     VALUES ($1, $2, $3)
     ON CONFLICT (user_id) DO UPDATE
       SET key_sealed = EXCLUDED.key_sealed, key_suffix = EXCLUDED.key_suffix, last_used_at = NULL,
           failed_at = NULL, failure_code = NULL, failed_notes = 0, notice_dismissed_at = NULL, updated_at = now()`,
    [userId, seal(key, sealKey), keySuffix(key)],
  );
  return loadAiKeyStatus(db, userId, env);
}

export async function removeAiKey(db: Db, userId: string, env: Env = process.env): Promise<AiKeyStatus> {
  await db.query("DELETE FROM user_ai_keys WHERE user_id = $1", [userId]);
  return loadAiKeyStatus(db, userId, env);
}

export async function dismissAiKeyNotice(db: Db, userId: string): Promise<void> {
  await db.query("UPDATE user_ai_keys SET notice_dismissed_at = now() WHERE user_id = $1", [userId]);
}

export async function recordByokOutcome(db: Db, credential: AiCredential | null, providerMetadata: unknown, options: { countsAsNote?: boolean } = {}): Promise<void> {
  if (!credential) return;
  const outcome = byokOutcome(providerMetadata);
  try {
    if (outcome.kind === "used") {
      await db.query(
        `UPDATE user_ai_keys SET last_used_at = now(), failed_at = NULL, failure_code = NULL, failed_notes = 0 WHERE user_id = $1 AND key_sealed = $2`,
        [credential.userId, credential.sealed],
      );
    } else if (outcome.kind === "failed") {
      await db.query(
        `UPDATE user_ai_keys
            SET failed_at = COALESCE(failed_at, now()), failure_code = $2, failed_notes = failed_notes + $3
          WHERE user_id = $1 AND key_sealed = $4`,
        [credential.userId, outcome.failure, options.countsAsNote ? 1 : 0, credential.sealed],
      );
    }
  } catch (error) {
    console.error("[aveia] não consegui registrar o uso da chave de IA da pessoa", error);
  }
}
