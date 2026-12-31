import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { createFolder } from "@/lib/folders";
import { loadSidebar } from "@/lib/meetings";
import { loadRecentFolderIds, rememberFolderVisit } from "@/lib/recent-folders";
import { createMigratedTestDatabase, hasTestDatabase, insertUser, type TestDatabase } from "../helpers/database";

process.env.ALLOWED_DOMAINS = "exemplo.com";
process.env.AVEIA_ADMIN_EMAILS = "lia.moreira@exemplo.com";

describe.skipIf(!hasTestDatabase)("times abertos por último na sidebar", () => {
  let database: TestDatabase;
  let lia: { id: string; email: string; name: string };
  let caio: { id: string; email: string; name: string };
  let teams: string[];

  beforeAll(async () => {
    database = await createMigratedTestDatabase();
    lia = await insertUser(database.pool, "lia.moreira@exemplo.com", "Lia Moreira");
    caio = await insertUser(database.pool, "caio.tavares@exemplo.com", "Caio Tavares");
    teams = [await createFolder(database.pool, lia.id, "Tecnologia")];
    for (const name of ["Comercial", "Conteúdo", "CX", "Executivo", "Financeiro"]) {
      teams.push(await createFolder(database.pool, lia.id, name, { joinCreator: false }));
    }
    await database.pool.query("UPDATE users SET preferences = preferences || '{\"tourSeenAt\":\"2026-11-01\"}'::jsonb WHERE id = $1", [lia.id]);
  });

  afterAll(async () => {
    await database.drop();
  });

  it("sem histórico, a admin vê só os times dela no topo", async () => {
    const sidebar = await loadSidebar(database.pool, lia);
    expect(sidebar.folders).toHaveLength(6);
    expect(sidebar.featuredFolderIds).toEqual([teams[0]]);
  });

  it("abrir times muda o topo e guarda o resto das preferências", async () => {
    await rememberFolderVisit(database.pool, lia.id, teams[3]!);
    await rememberFolderVisit(database.pool, lia.id, teams[5]!);
    await rememberFolderVisit(database.pool, lia.id, teams[3]!);
    expect(await loadRecentFolderIds(database.pool, lia.id)).toEqual([teams[3], teams[5]]);
    expect((await loadSidebar(database.pool, lia)).featuredFolderIds).toEqual([teams[3], teams[5], teams[0]]);
    const kept = await database.pool.query<{ seen: boolean }>("SELECT preferences ? 'tourSeenAt' AS seen FROM users WHERE id = $1", [lia.id]);
    expect(kept.rows[0]?.seen).toBe(true);
  });

  it("o histórico é de cada pessoa", async () => {
    expect(await loadRecentFolderIds(database.pool, caio.id)).toEqual([]);
  });
});
