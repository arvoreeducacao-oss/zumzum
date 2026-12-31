import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";

const MIGRATION_FILE_PATTERN = /^(\d+)_[a-z0-9_-]+\.sql$/;
const ADVISORY_LOCK_KEY = 4815162342;

export class MigrationError extends Error {
  constructor(message, migrationName, cause) {
    super(message, { cause });
    this.name = "MigrationError";
    this.migrationName = migrationName;
  }
}

function checksumOf(sql) {
  return createHash("sha256").update(sql).digest("hex");
}

export async function readMigrationFiles(directory) {
  const entries = await readdir(directory);
  const names = entries.filter((entry) => entry.endsWith(".sql")).sort();
  const seenNumbers = new Map();
  const migrations = [];
  for (const name of names) {
    const match = MIGRATION_FILE_PATTERN.exec(name);
    if (!match) {
      throw new MigrationError(`Nome de migration fora do padrão NNN_nome.sql: ${name}`, name);
    }
    const number = Number(match[1]);
    if (seenNumbers.has(number)) {
      throw new MigrationError(
        `Duas migrations com o mesmo número: ${seenNumbers.get(number)} e ${name}`,
        name,
      );
    }
    seenNumbers.set(number, name);
    const sql = await readFile(path.join(directory, name), "utf8");
    migrations.push({ name, number, sql, checksum: checksumOf(sql) });
  }
  return migrations.sort((left, right) => left.number - right.number);
}

export async function runMigrations({ pool, directory, log = () => {} }) {
  const migrations = await readMigrationFiles(directory);
  const client = await pool.connect();
  const applied = [];
  try {
    await client.query("SELECT pg_advisory_lock($1)", [ADVISORY_LOCK_KEY]);
    await client.query(
      `CREATE TABLE IF NOT EXISTS schema_migrations (
        name text PRIMARY KEY,
        checksum text NOT NULL,
        applied_at timestamptz NOT NULL DEFAULT now()
      )`,
    );
    const existing = await client.query("SELECT name, checksum FROM schema_migrations");
    const checksumByName = new Map(existing.rows.map((row) => [row.name, row.checksum]));
    const knownNames = new Set(migrations.map((migration) => migration.name));
    for (const name of checksumByName.keys()) {
      if (!knownNames.has(name)) {
        log(`aviso: o banco tem a migration ${name}, que este código não conhece`);
      }
    }
    for (const migration of migrations) {
      const appliedChecksum = checksumByName.get(migration.name);
      if (appliedChecksum !== undefined) {
        if (appliedChecksum !== migration.checksum) {
          throw new MigrationError(
            `A migration ${migration.name} já foi aplicada e o arquivo mudou depois. Migrations são só aditivas: crie uma nova.`,
            migration.name,
          );
        }
        continue;
      }
      try {
        await client.query("BEGIN");
        await client.query(migration.sql);
        await client.query("INSERT INTO schema_migrations (name, checksum) VALUES ($1, $2)", [
          migration.name,
          migration.checksum,
        ]);
        await client.query("COMMIT");
      } catch (error) {
        await client.query("ROLLBACK").catch(() => {});
        throw new MigrationError(
          `A migration ${migration.name} falhou e foi desfeita: ${error instanceof Error ? error.message : String(error)}`,
          migration.name,
          error,
        );
      }
      applied.push(migration.name);
      log(`migration aplicada: ${migration.name}`);
    }
    return { applied, total: migrations.length };
  } finally {
    await client.query("SELECT pg_advisory_unlock($1)", [ADVISORY_LOCK_KEY]).catch(() => {});
    client.release();
  }
}
