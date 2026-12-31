import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { databaseConfig } from "./lib/database-config.mjs";
import { runMigrations } from "./lib/migration-runner.mjs";
import { countRows, parseArguments, SERIAL_TABLES, TABLES_IN_RESTORE_ORDER } from "./lib/tables.mjs";

const options = parseArguments(process.argv.slice(2));
if (typeof options.dump !== "string" || typeof options.target !== "string") {
  console.error("Uso: node scripts/restore-check.mjs --dump arquivo.json --target postgres://.../banco_vazio");
  process.exit(2);
}

const dump = JSON.parse(await readFile(options.dump, "utf8"));
if (dump.format !== "aveia-export" || dump.version !== 1) {
  console.error("Este arquivo não é um export do ZumZum na versão 1.");
  process.exit(2);
}
if (dump.scope?.kind !== "all") {
  console.error("O restore-check só restaura export completo (sem --user): o export de uma pessoa aponta para dados de outras.");
  process.exit(2);
}

const migrationsDirectory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
const pool = new pg.Pool({ ...databaseConfig(options.target), max: 2 });
let failed = false;

try {
  const existing = await pool.query("SELECT count(*)::int AS total FROM information_schema.tables WHERE table_schema = 'public'");
  if (existing.rows[0].total > 0) {
    console.error("O banco de destino não está vazio. O restore-check só roda em banco vazio, para nunca passar por cima de dado.");
    process.exit(2);
  }
  const migrated = await runMigrations({ pool, directory: migrationsDirectory });
  console.log(`Migrations aplicadas no destino: ${migrated.applied.length}`);

  const client = await pool.connect();
  try {
    await client.query("BEGIN");
    const defaultFolders = [];
    for (const table of TABLES_IN_RESTORE_ORDER) {
      for (const row of dump.tables[table] ?? []) {
        let record = row;
        if (table === "users" && row.default_folder_id) {
          defaultFolders.push([row.id, row.default_folder_id]);
          record = { ...row, default_folder_id: null };
        }
        await client.query(
          `INSERT INTO ${table} SELECT * FROM jsonb_populate_record(NULL::${table}, $1::jsonb) ON CONFLICT DO NOTHING`,
          [JSON.stringify(record)],
        );
      }
    }
    for (const [userId, folderId] of defaultFolders) {
      await client.query("UPDATE users SET default_folder_id = $2 WHERE id = $1", [userId, folderId]);
    }
    for (const table of SERIAL_TABLES) {
      await client.query(`SELECT setval(pg_get_serial_sequence('${table}', 'id'), GREATEST((SELECT COALESCE(max(id), 0) FROM ${table}), 1))`);
    }
    await client.query("COMMIT");

    console.log("Conferência de contagens (export x restaurado):");
    for (const table of TABLES_IN_RESTORE_ORDER) {
      const expected = (dump.tables[table] ?? []).length;
      const actual = await countRows(client, table);
      const matches = expected === actual;
      if (!matches) failed = true;
      console.log(`  ${matches ? "ok  " : "ERRO"} ${table}: export ${expected}, restaurado ${actual}`);
    }
    const sample = (dump.tables.transcript_lines ?? [])[0];
    if (sample) {
      const restored = await client.query("SELECT text FROM transcript_lines WHERE id = $1", [sample.id]);
      const matches = restored.rows[0]?.text === sample.text;
      if (!matches) failed = true;
      console.log(`  ${matches ? "ok  " : "ERRO"} conteúdo de uma fala da transcrição confere`);
    }
  } catch (error) {
    await client.query("ROLLBACK").catch(() => {});
    throw error;
  } finally {
    client.release();
  }
} finally {
  await pool.end();
}

if (failed) {
  console.error("Restore conferido COM DIFERENÇA. Não confie neste export.");
  process.exit(1);
}
console.log("Restore conferido: todas as contagens batem.");
