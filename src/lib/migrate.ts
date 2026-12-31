import type { Pool } from "pg";
import { MigrationError, runMigrations } from "../../scripts/lib/migration-runner.mjs";
import { migrationsDirectory } from "./paths";

export { MigrationError };

export async function migrateOnBoot(pool: Pool, log: (message: string) => void): Promise<void> {
  const result = await runMigrations({ pool, directory: migrationsDirectory(), log });
  log(`migrations em dia: ${result.total} no total, ${result.applied.length} aplicadas agora`);
}
