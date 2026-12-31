import { mkdtemp, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { MigrationError, runMigrations } from "../../scripts/lib/migration-runner.mjs";
import { createEmptyTestDatabase, hasTestDatabase, MIGRATIONS_DIRECTORY, type TestDatabase } from "../helpers/database";

async function migrationsFolder(files: Record<string, string>): Promise<string> {
  const directory = await mkdtemp(path.join(os.tmpdir(), "aveia-migrations-"));
  for (const [name, sql] of Object.entries(files)) {
    await writeFile(path.join(directory, name), sql);
  }
  return directory;
}

async function tableExists(database: TestDatabase, table: string): Promise<boolean> {
  const result = await database.pool.query("SELECT to_regclass($1) AS found", [`public.${table}`]);
  return result.rows[0].found !== null;
}

describe.skipIf(!hasTestDatabase)("runner de migrations", () => {
  let database: TestDatabase;

  beforeEach(async () => {
    database = await createEmptyTestDatabase();
  });

  afterEach(async () => {
    await database.drop();
  });

  it("aplica em ordem numérica e registra cada uma", async () => {
    const directory = await migrationsFolder({
      "002_segunda.sql": "ALTER TABLE primeira ADD COLUMN nome text;",
      "001_primeira.sql": "CREATE TABLE primeira (id int);",
    });
    const result = await runMigrations({ pool: database.pool, directory });
    expect(result.applied).toEqual(["001_primeira.sql", "002_segunda.sql"]);
    const recorded = await database.pool.query("SELECT name FROM schema_migrations ORDER BY name");
    expect(recorded.rows.map((row) => row.name)).toEqual(["001_primeira.sql", "002_segunda.sql"]);
  });

  it("rodar de novo não reaplica nada", async () => {
    const directory = await migrationsFolder({ "001_primeira.sql": "CREATE TABLE primeira (id int);" });
    await runMigrations({ pool: database.pool, directory });
    const again = await runMigrations({ pool: database.pool, directory });
    expect(again.applied).toEqual([]);
    expect(again.total).toBe(1);
  });

  it("migration quebrada é desfeita inteira e o boot falha", async () => {
    const directory = await migrationsFolder({
      "001_primeira.sql": "CREATE TABLE primeira (id int);",
      "002_quebrada.sql": "CREATE TABLE meio_caminho (id int); SELECT * FROM tabela_que_nao_existe;",
      "003_depois.sql": "CREATE TABLE depois (id int);",
    });
    await expect(runMigrations({ pool: database.pool, directory })).rejects.toBeInstanceOf(MigrationError);
    expect(await tableExists(database, "primeira")).toBe(true);
    expect(await tableExists(database, "meio_caminho")).toBe(false);
    expect(await tableExists(database, "depois")).toBe(false);
    const recorded = await database.pool.query("SELECT name FROM schema_migrations");
    expect(recorded.rows.map((row) => row.name)).toEqual(["001_primeira.sql"]);
  });

  it("recusa migration já aplicada que foi editada depois", async () => {
    const first = await migrationsFolder({ "001_primeira.sql": "CREATE TABLE primeira (id int);" });
    await runMigrations({ pool: database.pool, directory: first });
    const edited = await migrationsFolder({ "001_primeira.sql": "CREATE TABLE primeira (id int, extra text);" });
    await expect(runMigrations({ pool: database.pool, directory: edited })).rejects.toThrow(/já foi aplicada/);
  });

  it("recusa número repetido e nome fora do padrão", async () => {
    const repeated = await migrationsFolder({ "001_a.sql": "SELECT 1;", "001_b.sql": "SELECT 1;" });
    await expect(runMigrations({ pool: database.pool, directory: repeated })).rejects.toThrow(/mesmo número/);
    const misnamed = await migrationsFolder({ "primeira.sql": "SELECT 1;" });
    await expect(runMigrations({ pool: database.pool, directory: misnamed })).rejects.toThrow(/fora do padrão/);
  });

  it("duas subidas ao mesmo tempo não aplicam em dobro", async () => {
    const directory = await migrationsFolder({ "001_primeira.sql": "CREATE TABLE primeira (id int);" });
    const results = await Promise.all([
      runMigrations({ pool: database.pool, directory }),
      runMigrations({ pool: database.pool, directory }),
    ]);
    expect(results.map((result) => result.applied.length).sort()).toEqual([0, 1]);
  });

  it("as migrations de verdade sobem num banco vazio e semeiam os modelos do ZumZum", async () => {
    await runMigrations({ pool: database.pool, directory: MIGRATIONS_DIRECTORY });
    const builtins = await database.pool.query("SELECT name, sections, thermometer FROM templates WHERE builtin ORDER BY name");
    expect(builtins.rows.map((row) => row.name)).toEqual(["Conversa com parceiro", "Entrevista", "Reunião de time"]);
    expect(builtins.rows[2].sections.map((section: { title: string }) => section.title)).toEqual([
      "Decisões",
      "Próximos passos",
      "Ficou em aberto",
    ]);
    expect(builtins.rows.map((row) => row.thermometer)).toEqual([true, false, false]);
    expect(builtins.rows[0].sections.map((section: { title: string }) => section.title)).toEqual([
      "O que a outra parte trouxe",
      "Combinados",
      "Ficou em aberto",
    ]);
  });
});
