import type pg from "pg";
import type { ContentEnv } from "./content-crypto.mjs";

export type ContentSpec = {
  table: string;
  keys: string[];
  scope: string;
  text?: Record<string, "seal" | "label">;
  json?: string[];
  bytes?: string[];
};

export type SealCounts = Record<string, number>;

export type SealOptions = { env?: ContentEnv; batch?: number; meetingId?: string; log?: (message: string) => void };

export const MEETING_CONTENT: ContentSpec[];
export const USER_CONTENT: ContentSpec[];

export function countUnsealed(client: pg.Pool | pg.Client): Promise<SealCounts>;
export function sealMeeting(pool: pg.Pool, meetingId: string, options?: SealOptions): Promise<SealCounts>;
export function sealUser(pool: pg.Pool, userId: string, options?: SealOptions): Promise<SealCounts>;
export function sealAllContent(pool: pg.Pool, options?: SealOptions): Promise<SealCounts>;
