import { z } from "zod";
import type { UsageMonth } from "./months";

type Env = Record<string, string | undefined>;
type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export type MonthlyAmounts = Record<string, number>;

export type SpendResult =
  | { status: "ok"; usd: MonthlyAmounts; hours?: MonthlyAmounts }
  | { status: "unconfigured" }
  | { status: "failed" };

const GATEWAY_REPORT_URL = "https://ai-gateway.vercel.sh/v1/report";
const ELEVENLABS_USAGE_URL = "https://api.elevenlabs.io/v1/usage/character-stats";
const REQUEST_TIMEOUT_MS = 10_000;

export function listFromEnv(raw: string | undefined): string[] {
  return (raw ?? "")
    .split(",")
    .map((entry) => entry.trim())
    .filter((entry) => entry.length > 0);
}

const amount = z.union([z.number(), z.string(), z.null()]).transform((value) => {
  const parsed = Number(value ?? 0);
  return Number.isFinite(parsed) ? parsed : 0;
});

const gatewayReportSchema = z.object({
  results: z.array(z.object({ api_key_name: z.string().nullish(), total_cost: amount.optional() })),
});

const elevenLabsUsageSchema = z.object({
  time: z.array(z.number()),
  usage: z.record(z.string(), z.array(amount)),
});

type Period = { startDate: string; endDate: string };

async function gatewayPeriodSpend(period: Period, apiKey: string, keyNames: string[], fetchImpl: FetchLike): Promise<number> {
  const query = new URLSearchParams({ start_date: period.startDate, end_date: period.endDate, group_by: "api_key_name" });
  const response = await fetchImpl(`${GATEWAY_REPORT_URL}?${query}`, {
    headers: { authorization: `Bearer ${apiKey}` },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`gateway report answered ${response.status}`);
  return gatewayReportSchema
    .parse(await response.json())
    .results.filter((row) => row.api_key_name && keyNames.includes(row.api_key_name))
    .reduce((sum, row) => sum + (row.total_cost ?? 0), 0);
}

export async function loadGatewaySpend(months: UsageMonth[], env: Env = process.env, fetchImpl: FetchLike = fetch): Promise<SpendResult> {
  const apiKey = env.AI_GATEWAY_API_KEY?.trim();
  const keyNames = listFromEnv(env.AVEIA_GATEWAY_KEY_NAMES);
  if (!apiKey || keyNames.length === 0) return { status: "unconfigured" };
  try {
    const totals = await Promise.all(months.map((month) => gatewayPeriodSpend(month, apiKey, keyNames, fetchImpl)));
    return { status: "ok", usd: Object.fromEntries(months.map((month, index) => [month.key, totals[index] ?? 0])) };
  } catch (error) {
    console.error(`[aveia] usage page could not read the gateway spend: ${error instanceof Error ? error.message : String(error)}`);
    return { status: "failed" };
  }
}

function monthKeyOf(unixMs: number): string {
  return new Date(unixMs).toISOString().slice(0, 7);
}

type ElevenLabsQuery = { metric: string; startDate: string; end: Date; interval: "day" | "month" };

async function elevenLabsSeries(query: ElevenLabsQuery, apiKey: string, keyNames: string[], fetchImpl: FetchLike): Promise<{ time: number; value: number }[]> {
  const params = new URLSearchParams({
    start_unix: String(Date.parse(`${query.startDate}T00:00:00Z`)),
    end_unix: String(query.end.getTime()),
    aggregation_interval: query.interval,
    breakdown_type: "all_api_keys",
    metric: query.metric,
  });
  const response = await fetchImpl(`${ELEVENLABS_USAGE_URL}?${params}`, {
    headers: { "xi-api-key": apiKey },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`elevenlabs usage answered ${response.status}`);
  const body = elevenLabsUsageSchema.parse(await response.json());
  return keyNames.flatMap((name) => (body.usage[name] ?? []).map((value, index) => ({ time: body.time[index] ?? Number.NaN, value })));
}

async function elevenLabsByKey(metric: string, months: UsageMonth[], apiKey: string, keyNames: string[], fetchImpl: FetchLike, now: Date): Promise<MonthlyAmounts> {
  const first = months[0];
  if (!first) return {};
  const series = await elevenLabsSeries({ metric, startDate: first.startDate, end: now, interval: "month" }, apiKey, keyNames, fetchImpl);
  const amounts: MonthlyAmounts = {};
  for (const point of series) {
    if (!Number.isFinite(point.time)) continue;
    const bucket = monthKeyOf(point.time);
    amounts[bucket] = (amounts[bucket] ?? 0) + point.value;
  }
  return amounts;
}

export async function loadElevenLabsSpend(
  months: UsageMonth[],
  env: Env = process.env,
  fetchImpl: FetchLike = fetch,
  now: Date = new Date(),
): Promise<SpendResult> {
  const apiKey = env.ELEVENLABS_API_KEY?.trim();
  const keyNames = listFromEnv(env.AVEIA_ELEVENLABS_KEY_NAMES);
  if (!apiKey || keyNames.length === 0) return { status: "unconfigured" };
  try {
    const [cents, minutes] = await Promise.all([
      elevenLabsByKey("fiat_units_spent", months, apiKey, keyNames, fetchImpl, now),
      elevenLabsByKey("minutes_used", months, apiKey, keyNames, fetchImpl, now),
    ]);
    const usd: MonthlyAmounts = {};
    const hours: MonthlyAmounts = {};
    for (const month of months) {
      usd[month.key] = (cents[month.key] ?? 0) / 100;
      hours[month.key] = (minutes[month.key] ?? 0) / 60;
    }
    return { status: "ok", usd, hours };
  } catch (error) {
    console.error(`[aveia] usage page could not read the ElevenLabs spend: ${error instanceof Error ? error.message : String(error)}`);
    return { status: "failed" };
  }
}

export async function loadRecentSpend(startDate: string, env: Env = process.env, fetchImpl: FetchLike = fetch, now: Date = new Date()): Promise<number | null> {
  const gatewayKey = env.AI_GATEWAY_API_KEY?.trim();
  const gatewayKeyNames = listFromEnv(env.AVEIA_GATEWAY_KEY_NAMES);
  const elevenLabsKey = env.ELEVENLABS_API_KEY?.trim();
  const elevenLabsKeyNames = listFromEnv(env.AVEIA_ELEVENLABS_KEY_NAMES);
  if (!gatewayKey || gatewayKeyNames.length === 0 || !elevenLabsKey || elevenLabsKeyNames.length === 0) return null;
  try {
    const [gateway, transcription] = await Promise.all([
      gatewayPeriodSpend({ startDate, endDate: now.toISOString().slice(0, 10) }, gatewayKey, gatewayKeyNames, fetchImpl),
      elevenLabsSeries({ metric: "fiat_units_spent", startDate, end: now, interval: "day" }, elevenLabsKey, elevenLabsKeyNames, fetchImpl),
    ]);
    return gateway + transcription.reduce((sum, point) => sum + point.value, 0) / 100;
  } catch (error) {
    console.error(`[aveia] usage page could not read the recent spend: ${error instanceof Error ? error.message : String(error)}`);
    return null;
  }
}
