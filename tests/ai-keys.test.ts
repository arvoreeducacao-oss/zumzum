import { describe, expect, it } from "vitest";
import { aiKeyDetail, aiKeyFailedText, aiKeyFailedTitle, aiKeyFixHint, aiKeyNeedsAttention, aiKeySettingsStatus } from "@/lib/ai-key-labels";
import { byokOutcome, byokProviderOptions, classifyAnthropicFailure, describeAiKey, normalizeAiKey, recordByokOutcome, saveAiKey } from "@/lib/ai-keys";
import { unseal } from "@/lib/calendar/seal";
import type { Db } from "@/lib/db";

const SEAL_KEY = Buffer.alloc(32, 7).toString("base64");
const ENV = { AVEIA_TOKEN_KEY: SEAL_KEY };
const VALID_KEY = "sk-ant-api03-abcdefghijklmnopqrstuvwxyz0123456789-a9F2";

function routing(...attempts: Record<string, unknown>[]) {
  return { gateway: { routing: { modelAttempts: [{ success: true, providerAttempts: attempts }] } } };
}

describe("byokOutcome", () => {
  it("says the personal key answered", () => {
    expect(byokOutcome(routing({ credentialType: "byok", success: true, statusCode: 200 }))).toEqual({ kind: "used" });
  });

  it("says the personal key failed when the gateway fell back to the system key", () => {
    const metadata = routing(
      { credentialType: "byok", success: false, statusCode: 401, error: "invalid x-api-key" },
      { credentialType: "system", success: true, statusCode: 200 },
    );
    expect(byokOutcome(metadata)).toEqual({ kind: "failed", failure: "invalid" });
  });

  it("reads the credit error before the status code", () => {
    const metadata = routing({ credentialType: "byok", success: false, statusCode: 400, error: "Your credit balance is too low to access the Anthropic API." });
    expect(byokOutcome(metadata)).toEqual({ kind: "failed", failure: "credits" });
  });

  it("ignores calls that never tried a personal key", () => {
    expect(byokOutcome(routing({ credentialType: "system", success: true }))).toEqual({ kind: "absent" });
    expect(byokOutcome(undefined)).toEqual({ kind: "absent" });
    expect(byokOutcome({ gateway: { routing: { modelAttempts: "x" } } })).toEqual({ kind: "absent" });
  });
});

describe("classifyAnthropicFailure", () => {
  it.each([
    [401, "invalid x-api-key", "invalid"],
    [400, "This API key is not scoped to a workspace, so this request must include the anthropic-workspace-id header", "workspace"],
    [403, "forbidden", "permission"],
    [429, "rate limited", "rate-limit"],
    [500, "overloaded", "unavailable"],
    [null, null, "unavailable"],
  ] as const)("%s %s → %s", (status, message, expected) => {
    expect(classifyAnthropicFailure(status, message)).toBe(expected);
  });
});

describe("byokProviderOptions", () => {
  it("sends nothing without a personal key", () => {
    expect(byokProviderOptions(null)).toEqual({});
  });

  it("sends the key as request-scoped BYOK for Anthropic", () => {
    expect(byokProviderOptions({ userId: "u", apiKey: VALID_KEY, sealed: "v1.x" })).toEqual({ providerOptions: { gateway: { byok: { anthropic: [{ apiKey: VALID_KEY }] } } } });
  });
});

describe("normalizeAiKey", () => {
  it("trims a valid key", () => {
    expect(normalizeAiKey(`  ${VALID_KEY}\n`)).toBe(VALID_KEY);
  });

  it.each([undefined, "", "sk-proj-123", "sk-ant-short"])("refuses %s", (value) => {
    expect(() => normalizeAiKey(value)).toThrow();
  });
});

describe("describeAiKey", () => {
  const base = {
    key_sealed: "x",
    key_suffix: "a9F2",
    last_used_at: null,
    failed_at: null,
    failure_code: null,
    failed_notes: 0,
    notice_dismissed_at: null,
    created_at: new Date("2026-11-28T12:00:00Z"),
    updated_at: new Date("2026-11-28T12:00:00Z"),
  };

  it("is missing without a row", () => {
    const status = describeAiKey(null, true);
    expect(status.state).toBe("missing");
    expect(aiKeyNeedsAttention(status)).toBe(true);
    expect(aiKeySettingsStatus(status).label).toBe("Falta configurar");
  });

  it("is ok while the key works", () => {
    const status = describeAiKey(base, true);
    expect(status.state).toBe("ok");
    expect(aiKeyNeedsAttention(status)).toBe(false);
    expect(aiKeySettingsStatus(status)).toEqual({ label: "Usando a sua chave", on: true });
  });

  it("shows the notice for a failure newer than the last dismissal", () => {
    const failedAt = new Date("2026-12-01T19:10:00Z");
    const status = describeAiKey({ ...base, failed_at: failedAt, failure_code: "credits", failed_notes: 3, notice_dismissed_at: new Date("2026-11-30T10:00:00Z") }, true);
    expect(status.state).toBe("failed");
    expect(status.failedNotes).toBe(3);
    expect(status.failure?.code).toBe("credits");
    expect(status.showNotice).toBe(true);
  });

  it("keeps the notice closed after the person closes it", () => {
    const status = describeAiKey({ ...base, failed_at: new Date("2026-12-01T19:10:00Z"), failure_code: "invalid", notice_dismissed_at: new Date("2026-12-01T20:00:00Z") }, true);
    expect(status.showNotice).toBe(false);
  });

  it("asks for nothing when the server cannot store keys", () => {
    expect(aiKeyNeedsAttention(describeAiKey(null, false))).toBe(false);
  });
});

describe("saveAiKey", () => {
  function fakeDb() {
    const writes: unknown[][] = [];
    const db: Db = {
      async query<Row>(text: string, values?: unknown[]) {
        if (text.startsWith("INSERT")) writes.push(values ?? []);
        return { rows: [] as Row[], rowCount: 0 };
      },
    };
    return { db, writes };
  }

  it("stores the key sealed and only its last characters in clear", async () => {
    const { db, writes } = fakeDb();
    await saveAiKey(db, "user-1", VALID_KEY, async () => null, ENV);
    const [userId, sealed, suffix] = writes[0] as [string, string, string];
    expect(userId).toBe("user-1");
    expect(sealed).not.toContain(VALID_KEY);
    expect(unseal(sealed, Buffer.from(SEAL_KEY, "base64"))).toBe(VALID_KEY);
    expect(suffix).toBe("a9F2");
  });

  it("saves nothing when Anthropic refuses the key", async () => {
    const { db, writes } = fakeDb();
    await expect(saveAiKey(db, "user-1", VALID_KEY, async () => "credits", ENV)).rejects.toThrow("créditos");
    expect(writes).toHaveLength(0);
  });

  it("refuses to store without the server's seal key", async () => {
    const { db } = fakeDb();
    await expect(saveAiKey(db, "user-1", VALID_KEY, async () => null, {})).rejects.toThrow("não está ligado");
  });
});

describe("ai key texts shared by site and app", () => {
  const failed = {
    suffix: "a9F2",
    savedAt: "2026-11-28T17:32:00.000Z",
    lastUsedAt: "2026-11-30T21:42:00.000Z",
    failedAt: "2026-12-01T22:10:00.000Z",
    failure: { code: "credits" as const, text: "A Anthropic respondeu que os créditos da sua conta acabaram." },
    failedNotes: 3,
  };

  it("describes the key in use with the day it was saved and its last note", () => {
    expect(aiKeyDetail(failed)).toBe("Chave terminada em a9F2, salva em 28 de novembro. A última nota usou essa chave em 30 de novembro, às 18:42.");
    expect(aiKeyDetail({ ...failed, lastUsedAt: null })).toBe("Chave terminada em a9F2, salva em 28 de novembro. Ela vai ser usada na próxima nota.");
  });

  it("says when the key failed and how many notes went out without it", () => {
    expect(aiKeyFailedTitle(failed)).toBe("Sua chave parou de funcionar em 1 de dezembro, às 19:10");
    expect(aiKeyFailedText(failed)).toBe("A Anthropic respondeu que os créditos da sua conta acabaram. Desde então, 3 notas saíram sem a sua chave. Nenhuma nota se perdeu.");
    expect(aiKeyFailedText({ ...failed, failedNotes: 1 })).toContain("Desde então, 1 nota saiu sem a sua chave.");
    expect(aiKeyFailedText({ ...failed, failedNotes: 0 })).toBe("A Anthropic respondeu que os créditos da sua conta acabaram. Nenhuma nota se perdeu.");
  });

  it("points to the fix that matches the failure", () => {
    expect(aiKeyFixHint(failed)).toBe("A chave salva termina em a9F2. Com créditos na conta da Anthropic, ela volta a funcionar sozinha na próxima nota.");
    expect(aiKeyFixHint({ ...failed, failure: { code: "invalid", text: "" } })).toBe("A chave salva termina em a9F2. Crie uma chave nova no console e cole aqui.");
    expect(aiKeyFixHint({ ...failed, failure: { code: "rate-limit", text: "" } })).toBe("A chave salva termina em a9F2. O ZumZum tenta de novo com ela na próxima nota.");
    expect(aiKeyFixHint({ ...failed, failure: { code: "workspace", text: "" } })).toBe("A chave salva termina em a9F2. Crie uma chave nova no console e cole aqui.");
  });
});

describe("recordByokOutcome", () => {
  function recordingDb() {
    const calls: { text: string; values: unknown[] }[] = [];
    const db: Db = {
      async query<Row>(text: string, values?: unknown[]) {
        calls.push({ text, values: values ?? [] });
        return { rows: [] as Row[], rowCount: 0 };
      },
    };
    return { db, calls };
  }

  const credential = { userId: "user-1", apiKey: VALID_KEY, sealed: "v1.old-key" };

  it("only touches the key that made the call, so a key saved meanwhile keeps its state", async () => {
    const { db, calls } = recordingDb();
    await recordByokOutcome(db, credential, routing({ credentialType: "byok", success: false, statusCode: 401 }), { countsAsNote: true });
    await recordByokOutcome(db, credential, routing({ credentialType: "byok", success: true }));
    expect(calls).toHaveLength(2);
    for (const call of calls) {
      expect(call.text).toContain("key_sealed = $");
      expect(call.values).toContain("v1.old-key");
    }
    expect(calls[0]?.values).toEqual(["user-1", "invalid", 1, "v1.old-key"]);
  });

  it("writes nothing without a personal key or when the gateway never tried it", async () => {
    const { db, calls } = recordingDb();
    await recordByokOutcome(db, null, routing({ credentialType: "byok", success: true }));
    await recordByokOutcome(db, credential, routing({ credentialType: "system", success: true }));
    expect(calls).toHaveLength(0);
  });
});
