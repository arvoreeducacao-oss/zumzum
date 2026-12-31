import { randomBytes } from "node:crypto";
import path from "node:path";
import pg from "pg";
import { runMigrations } from "../../scripts/lib/migration-runner.mjs";

export const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL ?? "";
export const hasTestDatabase = TEST_DATABASE_URL.length > 0;
export const MIGRATIONS_DIRECTORY = path.resolve(__dirname, "../../migrations");

export type TestDatabase = { pool: pg.Pool; url: string; name: string; drop: () => Promise<void> };

function ignoreTeardownError() {}

export async function createEmptyTestDatabase(): Promise<TestDatabase> {
  const name = `aveia_test_${randomBytes(6).toString("hex")}`;
  const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
  await admin.connect();
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const target = new URL(TEST_DATABASE_URL);
  target.pathname = `/${name}`;
  const url = target.toString();
  const pool = new pg.Pool({ connectionString: url, max: 5 });
  return {
    pool,
    url,
    name,
    drop: async () => {
      pool.on("error", ignoreTeardownError);
      await pool.end();
      const cleaner = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await cleaner.connect();
      await cleaner.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
      await cleaner.end();
    },
  };
}

export async function createMigratedTestDatabase(): Promise<TestDatabase> {
  const database = await createEmptyTestDatabase();
  await runMigrations({ pool: database.pool, directory: MIGRATIONS_DIRECTORY });
  return database;
}

export async function insertUser(pool: pg.Pool, email: string, name: string): Promise<{ id: string; email: string; name: string }> {
  const result = await pool.query<{ id: string }>("INSERT INTO users (email, name) VALUES ($1, $2) RETURNING id", [
    email,
    name,
  ]);
  return { id: result.rows[0]!.id, email, name };
}
