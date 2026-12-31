import type { MonthlyActivity } from "./activity";
import type { UsageMonth } from "./months";
import type { SpendResult } from "./spend";

export type UsageRow = {
  key: string;
  label: string;
  isCurrent: boolean;
  meetings: number;
  meetingHours: number;
  activePeople: number;
  gatewayUsd: number | null;
  elevenLabsUsd: number | null;
  elevenLabsHours: number | null;
  totalUsd: number | null;
};

function amountFor(spend: SpendResult, month: string): number | null {
  return spend.status === "ok" ? (spend.usd[month] ?? 0) : null;
}

function hoursFor(spend: SpendResult, month: string): number | null {
  return spend.status === "ok" && spend.hours ? (spend.hours[month] ?? 0) : null;
}

function isEmpty(row: UsageRow): boolean {
  return row.meetings === 0 && row.activePeople === 0 && !row.gatewayUsd && !row.elevenLabsUsd;
}

export function buildUsageRows(months: UsageMonth[], activity: MonthlyActivity[], gateway: SpendResult, elevenLabs: SpendResult): UsageRow[] {
  const activityByMonth = new Map(activity.map((entry) => [entry.month, entry]));
  const rows = months.map((month): UsageRow => {
    const entry = activityByMonth.get(month.key);
    const gatewayUsd = amountFor(gateway, month.key);
    const elevenLabsUsd = amountFor(elevenLabs, month.key);
    return {
      key: month.key,
      label: month.label,
      isCurrent: month.isCurrent,
      meetings: entry?.meetings ?? 0,
      meetingHours: entry?.meetingHours ?? 0,
      activePeople: entry?.activePeople ?? 0,
      gatewayUsd,
      elevenLabsUsd,
      elevenLabsHours: hoursFor(elevenLabs, month.key),
      totalUsd: gatewayUsd === null || elevenLabsUsd === null ? null : gatewayUsd + elevenLabsUsd,
    };
  });
  const firstUsed = rows.findIndex((row) => !isEmpty(row));
  return firstUsed === -1 ? rows.slice(-1) : rows.slice(firstUsed);
}
