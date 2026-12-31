import type pg from "pg";

export type SealedTokenColumn = { table: string; key: string; column: string };

export type ResealCounts = { total: number; resealed: number; alreadyCurrent: number; unreadable: number };

export type SealedTokenTable = "calendar_connections" | "granola_imports" | "user_ai_keys";

export const SEALED_TOKEN_COLUMNS: SealedTokenColumn[];

export function parseTokenKey(raw: string | undefined): Buffer | null;
export function sealToken(plain: string, key: Buffer): string;
export function unsealToken(sealed: string, key: Buffer): string | null;
export function resealTokens(
  pool: pg.Pool,
  options: { previous: Buffer | null; current: Buffer | null; apply?: boolean },
): Promise<Record<SealedTokenTable, ResealCounts>>;
