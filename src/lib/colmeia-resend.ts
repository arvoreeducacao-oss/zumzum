import type { Pool } from "pg";
import { withTransaction, type Db } from "./db";
import { colmeiaSetting } from "./colmeia-settings";

type Env = Record<string, string | undefined>;

export const RESEND_MAX_DAYS = 120;
const RUN_PATTERN = /^([a-z0-9-]{1,40}):(\d{1,3})(?::(retry))?$/;
const IDS_PATTERN = /^([a-z0-9-]{1,40}):ids:([a-z0-9]{8,24}(?:,[a-z0-9]{8,24}){0,49})$/;

export type ResendRun = { id: string; days: number; retryOnly: boolean; meetingIds?: string[] };
export type ResendPlan = { server: number; app: number; alreadySent: number };

const RETRY_FILTER = `
    AND EXISTS (SELECT 1 FROM colmeia_deliveries r WHERE r.meeting_id = m.id AND r.state IN ('rejected', 'failed')
      AND r.updated_at > now() - make_interval(days => $2))`;

function candidates(retryOnly: boolean): string {
  return retryOnly ? `${CANDIDATES}${RETRY_FILTER}` : CANDIDATES;
}

function candidateParams(days: number, retryOnly: boolean): number[] {
  return retryOnly ? [RESEND_MAX_DAYS, days] : [days];
}

const CANDIDATES = `
  SELECT m.id AS meeting_id,
    (EXISTS (SELECT 1 FROM meeting_e2e e WHERE e.meeting_id = m.id)
      OR EXISTS (SELECT 1 FROM web_sealed_parts w WHERE w.meeting_id = m.id)) AS sealed
  FROM meetings m
  WHERE m.deleted_at IS NULL AND m.capture_of IS NULL AND m.merged_into IS NULL
    AND m.state IN ('ready', 'summary-failed')
    AND m.ended_at > now() - make_interval(days => $1)
    AND NOT EXISTS (SELECT 1 FROM colmeia_deliveries d WHERE d.meeting_id = m.id AND d.state IN ('queued', 'sending'))`;

export function configuredResend(env: Env = process.env): ResendRun | null {
  const raw = colmeiaSetting(env, "COLMEIA_RESEND_RUN")?.trim() ?? "";
  const listed = IDS_PATTERN.exec(raw);
  if (listed) return { id: listed[1]!, days: RESEND_MAX_DAYS, retryOnly: false, meetingIds: [...new Set(listed[2]!.split(","))] };
  const match = RUN_PATTERN.exec(raw);
  if (!match) return null;
  const days = Number(match[2]);
  if (days < 1 || days > RESEND_MAX_DAYS) return null;
  return { id: match[1]!, days, retryOnly: match[3] === "retry" };
}

export async function planColmeiaResend(db: Db, days: number, retryOnly = false): Promise<ResendPlan> {
  const counted = await db.query<{ server: number; app: number; already_sent: number }>(
    `SELECT count(*) FILTER (WHERE NOT c.sealed)::int AS server, count(*) FILTER (WHERE c.sealed)::int AS app,
       count(d.meeting_id) FILTER (WHERE d.state = 'sent')::int AS already_sent
     FROM (${candidates(retryOnly)}) c LEFT JOIN colmeia_deliveries d ON d.meeting_id = c.meeting_id`,
    candidateParams(days, retryOnly),
  );
  const row = counted.rows[0]!;
  return { server: row.server, app: row.app, alreadySent: row.already_sent };
}

export async function queueColmeiaResend(db: Db, days: number, retryOnly = false): Promise<number> {
  const queuedAt = retryOnly
    ? "LEAST(now(), (SELECT min(q.updated_at) FROM colmeia_deliveries q WHERE q.state = 'queued')) - interval '1 second'"
    : "now()";
  const queued = await db.query(
    `INSERT INTO colmeia_deliveries (meeting_id, state, attempts, updated_at)
     SELECT c.meeting_id, 'queued', 1, ${queuedAt} FROM (${candidates(retryOnly)}) c
     ON CONFLICT (meeting_id) DO UPDATE SET state = 'queued', attempts = 1, updated_at = EXCLUDED.updated_at
     WHERE colmeia_deliveries.state NOT IN ('queued', 'sending')
     RETURNING meeting_id`,
    candidateParams(days, retryOnly),
  );
  return queued.rowCount ?? 0;
}

export async function queueListedResend(db: Db, meetingIds: string[]): Promise<number> {
  const queued = await db.query(
    `INSERT INTO colmeia_deliveries (meeting_id, state, attempts, updated_at)
     SELECT m.id, 'queued', 1, now() FROM meetings m
     WHERE m.id = ANY($1::text[]) AND m.deleted_at IS NULL AND m.capture_of IS NULL AND m.merged_into IS NULL AND m.state IN ('ready', 'summary-failed')
     ON CONFLICT (meeting_id) DO UPDATE SET state = 'queued', attempts = 1, updated_at = now()
     WHERE colmeia_deliveries.state <> 'sending'
     RETURNING meeting_id`,
    [meetingIds],
  );
  return queued.rowCount ?? 0;
}

type GlobalWithResend = typeof globalThis & { aveiaColmeiaResendChecked?: string };

export async function startConfiguredResend(pool: Pool, env: Env = process.env): Promise<number | null> {
  const run = configuredResend(env);
  if (!run) return null;
  const holder = globalThis as GlobalWithResend;
  if (holder.aveiaColmeiaResendChecked === run.id) return null;
  const queued = await withTransaction(pool, async (db) => {
    const claimed = await db.query("INSERT INTO colmeia_resend_runs (id, days) VALUES ($1, $2) ON CONFLICT (id) DO NOTHING RETURNING id", [run.id, run.days]);
    if ((claimed.rowCount ?? 0) === 0) return null;
    if (run.meetingIds) {
      const listed = await queueListedResend(db, run.meetingIds);
      await db.query("UPDATE colmeia_resend_runs SET queued = $2 WHERE id = $1", [run.id, listed]);
      console.log(`[aveia] colmeia resend ${run.id}: queued ${listed} of ${run.meetingIds.length} listed meetings at the end of the queue`);
      return listed;
    }
    const plan = await planColmeiaResend(db, run.days, run.retryOnly);
    const count = await queueColmeiaResend(db, run.days, run.retryOnly);
    await db.query("UPDATE colmeia_resend_runs SET queued = $2 WHERE id = $1", [run.id, count]);
    console.log(`[aveia] colmeia resend ${run.id}: queued ${count} of the last ${run.days} days${run.retryOnly ? " that Colmeia did not take" : ""} (server ${plan.server}, app ${plan.app}, already sent ${plan.alreadySent})`);
    return count;
  });
  holder.aveiaColmeiaResendChecked = run.id;
  return queued;
}
