import type { Db } from "../db";
import type { UsageMonth } from "./months";

export type MonthlyActivity = {
  month: string;
  meetings: number;
  meetingHours: number;
  activePeople: number;
};

export type AudienceSnapshot = {
  everActive: number;
  activeLastWeek: number;
  activeLastMonth: number;
};

const REPORT_TIME_ZONE = "America/Sao_Paulo";

type ActivityRow = { month: string; meetings: number; meeting_seconds: number; active_people: number };

export async function loadMonthlyActivity(db: Db, months: UsageMonth[]): Promise<MonthlyActivity[]> {
  const first = months[0];
  if (!first) return [];
  const result = await db.query<ActivityRow>(
    `WITH recorded AS (
       SELECT to_char(started_at AT TIME ZONE $1, 'YYYY-MM') AS month, owner_id AS user_id, seconds
       FROM meetings
       WHERE source <> 'granola' AND seconds > 0 AND started_at >= ($2::date)::timestamp AT TIME ZONE $1
     ),
     dictated AS (
       SELECT to_char(created_at AT TIME ZONE $1, 'YYYY-MM') AS month, user_id
       FROM dictations
       WHERE created_at >= ($2::date)::timestamp AT TIME ZONE $1
     ),
     asked AS (
       SELECT to_char(created_at AT TIME ZONE $1, 'YYYY-MM') AS month, user_id
       FROM ask_messages
       WHERE created_at >= ($2::date)::timestamp AT TIME ZONE $1
     ),
     active AS (
       SELECT month, user_id FROM recorded
       UNION SELECT month, user_id FROM dictated
       UNION SELECT month, user_id FROM asked
     ),
     meeting_totals AS (
       SELECT month, count(*)::int AS meetings, coalesce(sum(seconds), 0)::float8 AS meeting_seconds
       FROM recorded GROUP BY month
     ),
     active_totals AS (
       SELECT month, count(*)::int AS active_people FROM active GROUP BY month
     )
     SELECT months.month,
       coalesce(meeting_totals.meetings, 0) AS meetings,
       coalesce(meeting_totals.meeting_seconds, 0) AS meeting_seconds,
       coalesce(active_totals.active_people, 0) AS active_people
     FROM unnest($3::text[]) AS months(month)
     LEFT JOIN meeting_totals USING (month)
     LEFT JOIN active_totals USING (month)`,
    [REPORT_TIME_ZONE, first.startDate, months.map((month) => month.key)],
  );
  const byMonth = new Map(result.rows.map((row) => [row.month, row]));
  return months.map((month) => {
    const row = byMonth.get(month.key);
    return {
      month: month.key,
      meetings: row?.meetings ?? 0,
      meetingHours: (row?.meeting_seconds ?? 0) / 3600,
      activePeople: row?.active_people ?? 0,
    };
  });
}

type AudienceRow = { ever_active: number; active_last_week: number; active_last_month: number };

export async function loadAudienceSnapshot(db: Db): Promise<AudienceSnapshot> {
  const result = await db.query<AudienceRow>(
    `WITH engaged AS (
       SELECT u.id, u.last_seen_at
       FROM users u
       WHERE u.last_seen_at > u.created_at + interval '1 minute'
         OR EXISTS (SELECT 1 FROM meetings m WHERE m.owner_id = u.id)
         OR EXISTS (SELECT 1 FROM dictations d WHERE d.user_id = u.id)
         OR EXISTS (SELECT 1 FROM ask_messages a WHERE a.user_id = u.id)
         OR EXISTS (SELECT 1 FROM device_tokens t WHERE t.user_id = u.id)
     )
     SELECT count(*)::int AS ever_active,
       count(*) FILTER (WHERE last_seen_at > now() - interval '7 days')::int AS active_last_week,
       count(*) FILTER (WHERE last_seen_at > now() - interval '30 days')::int AS active_last_month
     FROM engaged`,
  );
  const row = result.rows[0];
  return {
    everActive: row?.ever_active ?? 0,
    activeLastWeek: row?.active_last_week ?? 0,
    activeLastMonth: row?.active_last_month ?? 0,
  };
}
