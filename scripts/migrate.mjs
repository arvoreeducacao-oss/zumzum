import path from "node:path";
import { fileURLToPath } from "node:url";
import pg from "pg";
import { databaseConfig } from "./lib/database-config.mjs";
import { runMigrations } from "./lib/migration-runner.mjs";

const connectionString = process.env.DATABASE_URL;
if (!connectionString) {
  console.error("Defina DATABASE_URL.");
  process.exit(2);
}
const pool = new pg.Pool({ ...databaseConfig(connectionString), max: 2 });
try {
  const directory = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../migrations");
  const result = await runMigrations({ pool, directory, log: (message) => console.log(message) });
  console.log(`Migrations em dia: ${result.total} no total, ${result.applied.length} aplicadas agora.`);
} finally {
  await pool.end();
}
