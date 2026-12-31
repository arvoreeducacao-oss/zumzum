import type { Pool } from "pg";

export class MigrationError extends Error {
  migrationName: string;
  constructor(message: string, migrationName: string, cause?: unknown);
}

export type MigrationFile = { name: string; number: number; sql: string; checksum: string };

export function readMigrationFiles(directory: string): Promise<MigrationFile[]>;

export function runMigrations(input: {
  pool: Pool;
  directory: string;
  log?: (message: string) => void;
}): Promise<{ applied: string[]; total: number }>;
