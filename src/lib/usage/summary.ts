import type { Db } from "../db";
import { type AudienceSnapshot, loadAudienceSnapshot, loadMonthlyActivity } from "./activity";
import { monthBusinessDays, recentBusinessDays } from "./business-days";
import { recentMonths } from "./months";
import { buildUsageRows, type UsageRow } from "./report";
import { loadElevenLabsSpend, loadGatewaySpend, loadRecentSpend, type SpendResult } from "./spend";

const MONTH_COUNT = 6;
const RECENT_BUSINESS_DAYS = 10;

const USD = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD" });
const USD_WHOLE = new Intl.NumberFormat("pt-BR", { style: "currency", currency: "USD", minimumFractionDigits: 0, maximumFractionDigits: 0 });
const WHOLE = new Intl.NumberFormat("pt-BR", { maximumFractionDigits: 0 });

export const USAGE_TIPS = {
  spend: "Soma o AI Gateway e a ElevenLabs, pelo custo das chaves do ZumZum. O ditado entra junto.",
  forecast:
    "Gasto até hoje, mais o ritmo das duas últimas semanas úteis vezes os dias úteis que faltam. Fim de semana e feriado ficam de fora.",
  active:
    "Quem abriu o ZumZum nos últimos 30 dias, entre as pessoas que já usaram. Já usou quem voltou depois do primeiro acesso, gravou, ditou, perguntou ou conectou a extensão ou o app.",
  ownKey: "Pessoas ativas nos últimos 30 dias com uma chave da Anthropic salva que funcionou na última nota.",
  notes: "Gasto das chaves do ZumZum no AI Gateway da Vercel: notas, perguntas e limpeza do ditado.",
  transcription: "Gasto da chave do ZumZum na ElevenLabs: transcrição das reuniões e do ditado.",
  people: "Quem gravou reunião, ditou ou fez pergunta no mês. Quem só leu notas não entra.",
} as const;

export type UsageTile = {
  key: "spend" | "forecast" | "meetings" | "active" | "own-key";
  group: "cost" | "usage";
  label: string;
  value: string;
  detail: string | null;
  tip: string | null;
};

export type UsageColumn = { key: "month" | "notes" | "transcription" | "total" | "meetings" | "people"; label: string; tip: string | null };

export type UsageMonthRow = {
  key: string;
  month: string;
  current: boolean;
  notes: string;
  transcription: string;
  total: string;
  meetings: string;
  people: string;
};

export type UsageSummary = { warning: string | null; tiles: UsageTile[]; columns: UsageColumn[]; rows: UsageMonthRow[] };

export const USAGE_COLUMNS: UsageColumn[] = [
  { key: "month", label: "Mês", tip: null },
  { key: "notes", label: "Notas e respostas", tip: USAGE_TIPS.notes },
  { key: "transcription", label: "Transcrição", tip: USAGE_TIPS.transcription },
  { key: "total", label: "Total", tip: null },
  { key: "meetings", label: "Reuniões", tip: null },
  { key: "people", label: "Pessoas", tip: USAGE_TIPS.people },
];

function money(value: number | null): string {
  return value === null ? "—" : USD.format(value);
}

export type RecentSpend = { usd: number | null; businessDays: number };

export function forecastMonthSpend(spentUsd: number | null, recent: RecentSpend, now: Date): number | null {
  if (spentUsd === null || recent.usd === null || recent.businessDays <= 0) return null;
  const { elapsed, total } = monthBusinessDays(now);
  return spentUsd + (recent.usd / recent.businessDays) * Math.max(total - elapsed, 0);
}

function sourceWarning(name: string, spend: SpendResult): string | null {
  if (spend.status === "failed") return `Não consegui ler o gasto ${name} agora. Tente de novo em alguns minutos.`;
  if (spend.status === "unconfigured") return `O gasto ${name} não está configurado neste servidor.`;
  return null;
}

export function summarizeUsage(input: {
  rows: UsageRow[];
  audience: AudienceSnapshot;
  ownKey: number;
  gateway: SpendResult;
  elevenLabs: SpendResult;
  recent: RecentSpend;
  now: Date;
}): UsageSummary {
  const current = input.rows[input.rows.length - 1];
  const monthName = current?.label.split(" ")[0]?.toLowerCase() ?? "";
  const monthDetail = monthName ? `${monthName}, até hoje` : null;
  const forecastUsd = current?.isCurrent ? forecastMonthSpend(current.totalUsd, input.recent, input.now) : null;
  const warnings = [sourceWarning("do AI Gateway", input.gateway), sourceWarning("da ElevenLabs", input.elevenLabs)].filter((text): text is string => text !== null);
  return {
    warning: warnings.length > 0 ? warnings.join(" ") : null,
    tiles: [
      { key: "spend", group: "cost", label: "Gasto do mês", value: money(current?.totalUsd ?? null), detail: monthDetail, tip: USAGE_TIPS.spend },
      {
        key: "forecast",
        group: "cost",
        label: "Previsão do mês",
        value: forecastUsd === null ? "—" : USD_WHOLE.format(forecastUsd),
        detail: monthName ? `${monthName} inteiro, no ritmo atual` : null,
        tip: USAGE_TIPS.forecast,
      },
      { key: "meetings", group: "usage", label: "Reuniões do mês", value: WHOLE.format(current?.meetings ?? 0), detail: monthDetail, tip: null },
      {
        key: "active",
        group: "usage",
        label: "Ativas, 30 dias",
        value: WHOLE.format(input.audience.activeLastMonth),
        detail: `${WHOLE.format(input.audience.everActive)} já usaram o ZumZum`,
        tip: USAGE_TIPS.active,
      },
      {
        key: "own-key",
        group: "usage",
        label: "Chave própria",
        value: WHOLE.format(input.ownKey),
        detail: `de ${WHOLE.format(input.audience.activeLastMonth)} ativas`,
        tip: USAGE_TIPS.ownKey,
      },
    ],
    columns: USAGE_COLUMNS,
    rows: [...input.rows].reverse().map((row) => ({
      key: row.key,
      month: row.label,
      current: row.isCurrent,
      notes: money(row.gatewayUsd),
      transcription: money(row.elevenLabsUsd),
      total: money(row.totalUsd),
      meetings: WHOLE.format(row.meetings),
      people: WHOLE.format(row.activePeople),
    })),
  };
}

export async function countOwnKeys(db: Db): Promise<number> {
  const result = await db.query<{ own_key: number }>(
    `SELECT count(*)::int AS own_key
       FROM user_ai_keys k
       JOIN users u ON u.id = k.user_id
      WHERE k.failed_at IS NULL
        AND k.last_used_at IS NOT NULL
        AND u.last_seen_at > now() - interval '30 days'`,
  );
  return result.rows[0]?.own_key ?? 0;
}

export async function loadUsageSummary(db: Db): Promise<UsageSummary> {
  const now = new Date();
  const months = recentMonths(MONTH_COUNT, now);
  const recentWindow = recentBusinessDays(now, RECENT_BUSINESS_DAYS);
  const [activity, audience, ownKey, gateway, elevenLabs, recentUsd] = await Promise.all([
    loadMonthlyActivity(db, months),
    loadAudienceSnapshot(db),
    countOwnKeys(db),
    loadGatewaySpend(months),
    loadElevenLabsSpend(months),
    loadRecentSpend(recentWindow.startDate, process.env, fetch, now),
  ]);
  return summarizeUsage({ rows: buildUsageRows(months, activity, gateway, elevenLabs), audience, ownKey, gateway, elevenLabs, recent: { usd: recentUsd, businessDays: recentWindow.days }, now });
}
