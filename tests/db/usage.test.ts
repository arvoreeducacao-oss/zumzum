import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { loadAudienceSnapshot, loadMonthlyActivity } from "@/lib/usage/activity";
import { recentMonths } from "@/lib/usage/months";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

const MONTHS = recentMonths(3, new Date("2026-12-02T13:00:00Z"));

describe.skipIf(!hasTestDatabase)("usage report queries", () => {
  let database: TestDatabase;

  const meeting = (id: string, ownerId: string, source: string, startedAt: string, seconds: number) =>
    database.pool.query("INSERT INTO meetings (id, owner_id, source, state, started_at, seconds) VALUES ($1, $2, $3, 'ready', $4, $5)", [
      id,
      ownerId,
      source,
      startedAt,
      seconds,
    ]);

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    const lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    const caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    const dani = await insertUser(database.pool, "dani.prado@exemplo.com", "Dani Prado");
    const bia = await insertUser(database.pool, "bia.lopes@exemplo.com", "Bia Lopes");
    const teamOnly = await insertUser(database.pool, "ana.reis@exemplo.com", "Ana Reis");
    await database.pool.query("UPDATE users SET created_at = now() - interval '40 days', last_seen_at = now() - interval '2 days' WHERE id = $1", [lia.id]);
    await database.pool.query("UPDATE users SET created_at = now() - interval '40 days', last_seen_at = now() - interval '20 days' WHERE id = $1", [caio.id]);
    await database.pool.query("UPDATE users SET created_at = now() - interval '40 days', last_seen_at = now() - interval '35 days' WHERE id = $1", [dani.id]);
    await database.pool.query("UPDATE users SET created_at = now() - interval '3 days', last_seen_at = now() - interval '3 days' WHERE id IN ($1, $2)", [
      bia.id,
      teamOnly.id,
    ]);
    await database.pool.query("INSERT INTO device_tokens (user_id, token_hash) VALUES ($1, 'hash-bia')", [bia.id]);
    await meeting("m-oct-late-night", lia.id, "captions", "2026-11-01T02:30:00Z", 1800);
    await meeting("m-nov-1", lia.id, "audio", "2026-11-10T13:00:00Z", 3600);
    await meeting("m-nov-2", caio.id, "app", "2026-11-11T13:00:00Z", 1800);
    await meeting("m-nov-empty", caio.id, "audio", "2026-11-12T13:00:00Z", 0);
    await meeting("m-nov-imported", dani.id, "granola", "2026-11-13T13:00:00Z", 7200);
    await meeting("m-dec-1", lia.id, "captions", "2026-12-01T15:00:00Z", 900);
    await database.pool.query("INSERT INTO dictations (user_id, mode, raw, text, duration_ms, created_at) VALUES ($1, 'dictate', 'oi', 'Oi.', 4000, '2026-11-20T12:00:00Z')", [
      dani.id,
    ]);
    await database.pool.query("INSERT INTO ask_messages (user_id, question, created_at) VALUES ($1, 'O que ficou decidido?', '2026-12-01T16:00:00Z')", [
      caio.id,
    ]);
  });

  afterAll(async () => {
    await database?.drop();
  });

  it("counts meetings, recorded hours and active people per month in Sao Paulo time", async () => {
    const activity = await loadMonthlyActivity(database.pool, MONTHS);
    expect(activity).toEqual([
      { month: "2026-10", meetings: 1, meetingHours: 0.5, activePeople: 1 },
      { month: "2026-11", meetings: 2, meetingHours: 1.5, activePeople: 3 },
      { month: "2026-12", meetings: 1, meetingHours: 0.25, activePeople: 2 },
    ]);
  });

  it("counts who really used the app, leaving out people only added to a team", async () => {
    expect(await loadAudienceSnapshot(database.pool)).toEqual({ everActive: 4, activeLastWeek: 2, activeLastMonth: 3 });
  });
});
