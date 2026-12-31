import type { Pool, PoolClient, Client } from "pg";

export type AliasEntry = { email: string; alias: string };

export type AliasImportSummary = { added: number; already: number; noUser: number; skipped: number };

export function readAliasEntries(parsed: unknown): AliasEntry[];

export function importAliases(db: Pool | PoolClient | Client, entries: AliasEntry[], options?: { confirm?: boolean }): Promise<AliasImportSummary>;
