import { randomBytes } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { resealTokens } from "../../scripts/lib/token-reseal.mjs";
import { seal, unseal } from "@/lib/calendar/seal";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

describe.skipIf(!hasTestDatabase)("reseal of tokens sealed with the token key", () => {
  let database: TestDatabase;
  const previous = randomBytes(32);
  const current = randomBytes(32);
  const stranger = randomBytes(32);
  let lia: { id: string };
  let caio: { id: string };
  let bia: { id: string };

  const sealedValues = async () => {
    const calendar = await database.pool.query("SELECT user_id, refresh_token_sealed AS sealed FROM calendar_connections ORDER BY user_id");
    const granola = await database.pool.query("SELECT user_id, token_sealed AS sealed FROM granola_imports ORDER BY user_id");
    const aiKeys = await database.pool.query("SELECT user_id, key_sealed AS sealed FROM user_ai_keys ORDER BY user_id");
    return { calendar: calendar.rows, granola: granola.rows, aiKeys: aiKeys.rows };
  };

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    lia = await insertUser(database.pool, "lia.moreira@example.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@example.com", "Caio Tavares");
    bia = await insertUser(database.pool, "bia.ramos@example.com", "Bia Ramos");
    await database.pool.query("INSERT INTO calendar_connections (user_id, google_email, refresh_token_sealed) VALUES ($1, $2, $3), ($4, $5, $6), ($7, $8, $9)", [
      lia.id,
      "lia.moreira@example.com",
      seal("lia-refresh", previous),
      caio.id,
      "caio.tavares@example.com",
      seal("caio-refresh", current),
      bia.id,
      "bia.ramos@example.com",
      seal("bia-refresh", stranger),
    ]);
    await database.pool.query("INSERT INTO granola_imports (user_id, granola_email, token_sealed, state) VALUES ($1, $2, $3, 'done'), ($4, $5, NULL, 'stopped')", [
      lia.id,
      "lia.moreira@example.com",
      seal(JSON.stringify({ clientId: "client", accessToken: "access", expiresAt: 1 }), previous),
      caio.id,
      "caio.tavares@example.com",
    ]);
    await database.pool.query("INSERT INTO user_ai_keys (user_id, key_sealed, key_suffix) VALUES ($1, $2, 'abcd')", [lia.id, seal("sk-ant-lia", previous)]);
  });

  afterAll(async () => {
    await database?.drop();
  });

  it("counts without writing on a dry run", async () => {
    const before = await sealedValues();
    const counts = await resealTokens(database.pool, { previous, current });
    expect(counts).toEqual({
      calendar_connections: { total: 3, resealed: 1, alreadyCurrent: 1, unreadable: 1 },
      granola_imports: { total: 1, resealed: 1, alreadyCurrent: 0, unreadable: 0 },
      user_ai_keys: { total: 1, resealed: 1, alreadyCurrent: 0, unreadable: 0 },
    });
    expect(await sealedValues()).toEqual(before);
  });

  it("seals again with the current key and keeps every value", async () => {
    await resealTokens(database.pool, { previous, current, apply: true });
    const after = await sealedValues();
    const opened = (rows: { user_id: string; sealed: string }[], userId: string) => unseal(rows.find((row) => row.user_id === userId)!.sealed, current);
    expect(opened(after.calendar, lia.id)).toBe("lia-refresh");
    expect(opened(after.calendar, caio.id)).toBe("caio-refresh");
    expect(opened(after.calendar, bia.id)).toBeNull();
    expect(JSON.parse(opened(after.granola, lia.id)!)).toEqual({ clientId: "client", accessToken: "access", expiresAt: 1 });
    expect(opened(after.aiKeys, lia.id)).toBe("sk-ant-lia");
  });

  it("finds nothing left to reseal on a second run", async () => {
    const counts = await resealTokens(database.pool, { previous, current, apply: true });
    expect(counts.calendar_connections).toEqual({ total: 3, resealed: 0, alreadyCurrent: 2, unreadable: 1 });
    expect(counts.granola_imports.resealed).toBe(0);
    expect(counts.user_ai_keys.resealed).toBe(0);
  });

  it("refuses the same key on both sides", async () => {
    await expect(resealTokens(database.pool, { previous: current, current })).rejects.toThrow("same");
  });
});
