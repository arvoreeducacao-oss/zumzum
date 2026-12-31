import { afterEach, describe, expect, it, vi } from "vitest";
import { canSeeUsage, usageViewerEmails } from "@/lib/admin";
import { easterSunday, holidaysOf, isoDay, monthBusinessDays, recentBusinessDays } from "@/lib/usage/business-days";
import { recentMonths } from "@/lib/usage/months";
import { buildUsageRows } from "@/lib/usage/report";
import { listFromEnv, loadElevenLabsSpend, loadGatewaySpend, loadRecentSpend } from "@/lib/usage/spend";
import { forecastMonthSpend, summarizeUsage, USAGE_COLUMNS } from "@/lib/usage/summary";

const NOW = new Date("2026-12-02T13:00:00Z");
const MONTHS = recentMonths(3, NOW);

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("usage viewers", () => {
  const env = { AVEIA_USAGE_EMAILS: " Lia.Moreira@exemplo.com , caio.tavares@exemplo.com,,not-an-email " };

  it("reads the allowlist and ignores invalid entries", () => {
    expect(usageViewerEmails(env)).toEqual(["lia.moreira@exemplo.com", "caio.tavares@exemplo.com"]);
    expect(usageViewerEmails({})).toEqual([]);
  });

  it("lets only the listed people see the page", () => {
    expect(canSeeUsage("LIA.moreira@exemplo.com", env)).toBe(true);
    expect(canSeeUsage("dani.prado@exemplo.com", env)).toBe(false);
    expect(canSeeUsage("lia.moreira@exemplo.com", {})).toBe(false);
  });
});

describe("recentMonths", () => {
  it("lists the last months up to today, oldest first", () => {
    expect(MONTHS.map((month) => [month.key, month.startDate, month.endDate, month.isCurrent])).toEqual([
      ["2026-10", "2026-10-01", "2026-10-31", false],
      ["2026-11", "2026-11-01", "2026-11-30", false],
      ["2026-12", "2026-12-01", "2026-12-02", true],
    ]);
    expect(MONTHS[2]?.label).toBe("Dezembro 2026");
  });

  it("crosses the year boundary", () => {
    expect(recentMonths(2, new Date("2027-01-10T12:00:00Z")).map((month) => month.key)).toEqual(["2026-12", "2027-01"]);
  });
});

describe("business days", () => {
  it("finds Easter and the holidays that move with it", () => {
    expect(isoDay(easterSunday(2025))).toBe("2025-04-20");
    expect(isoDay(easterSunday(2026))).toBe("2026-04-05");
    expect(isoDay(easterSunday(2027))).toBe("2027-03-28");
    expect([...holidaysOf(2026)].filter((day) => day < "2026-07-01").sort()).toEqual([
      "2026-01-01",
      "2026-02-16",
      "2026-02-17",
      "2026-04-03",
      "2026-04-21",
      "2026-05-01",
      "2026-06-04",
    ]);
  });

  it("counts the business days of the month and how much of them has passed", () => {
    expect(monthBusinessDays(new Date("2026-12-01T00:00:00Z"))).toEqual({ elapsed: 0, total: 22 });
    expect(monthBusinessDays(new Date("2026-12-04T12:00:00Z"))).toEqual({ elapsed: 3.5, total: 22 });
    expect(monthBusinessDays(new Date("2026-11-30T23:59:59.999Z")).total).toBe(19);
  });

  it("does not move on the weekend", () => {
    expect(monthBusinessDays(new Date("2026-12-05T00:00:00Z")).elapsed).toBe(4);
    expect(monthBusinessDays(new Date("2026-12-06T20:00:00Z")).elapsed).toBe(4);
  });

  it("looks back over the last full business days, across the month and skipping holidays", () => {
    expect(recentBusinessDays(new Date("2026-12-04T12:00:00Z"), 10)).toEqual({ startDate: "2026-11-19", days: 10.5 });
    expect(recentBusinessDays(new Date("2026-12-05T15:00:00Z"), 10)).toEqual({ startDate: "2026-11-23", days: 10 });
  });
});

describe("forecastMonthSpend", () => {
  const friday = new Date("2026-12-04T12:00:00Z");

  it("adds the recent pace over the business days left to what was already spent", () => {
    expect(forecastMonthSpend(35, { usd: 105, businessDays: 10.5 }, friday)).toBeCloseTo(220, 6);
  });

  it("needs both the spend and the recent pace", () => {
    expect(forecastMonthSpend(null, { usd: 105, businessDays: 10.5 }, friday)).toBeNull();
    expect(forecastMonthSpend(35, { usd: null, businessDays: 10.5 }, friday)).toBeNull();
  });

  it("matches the spend on the last moment of the month", () => {
    expect(forecastMonthSpend(195.31, { usd: 100, businessDays: 10 }, new Date("2026-11-30T23:59:59.999Z"))).toBeCloseTo(195.31, 2);
  });
});

describe("listFromEnv", () => {
  it("splits, trims and drops empty entries", () => {
    expect(listFromEnv(" aveia , aveia-ditado,, ")).toEqual(["aveia", "aveia-ditado"]);
    expect(listFromEnv(undefined)).toEqual([]);
  });
});

describe("loadGatewaySpend", () => {
  const env = { AI_GATEWAY_API_KEY: "fake-gateway-key", AVEIA_GATEWAY_KEY_NAMES: "aveia,aveia-ditado" };

  it("sums only the configured keys, month by month", async () => {
    const urls: string[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      urls.push(url);
      const month = new URL(url).searchParams.get("start_date");
      const cost = month === "2026-11-01" ? "40.5" : 1;
      return jsonResponse({
        results: [
          { api_key_name: "aveia", total_cost: cost },
          { api_key_name: "aveia-ditado", total_cost: 2 },
          { api_key_name: "another-feature", total_cost: 999 },
          { api_key_name: null, total_cost: 5 },
        ],
      });
    });
    const spend = await loadGatewaySpend(MONTHS, env, fetchImpl);
    expect(spend).toEqual({ status: "ok", usd: { "2026-10": 3, "2026-11": 42.5, "2026-12": 3 } });
    const december = new URL(urls[2]!);
    expect(december.searchParams.get("end_date")).toBe("2026-12-02");
    expect(december.searchParams.get("group_by")).toBe("api_key_name");
  });

  it("stays unconfigured without the key or the key names", async () => {
    const fetchImpl = vi.fn();
    expect(await loadGatewaySpend(MONTHS, { AI_GATEWAY_API_KEY: "fake-gateway-key" }, fetchImpl)).toEqual({ status: "unconfigured" });
    expect(await loadGatewaySpend(MONTHS, { AVEIA_GATEWAY_KEY_NAMES: "aveia" }, fetchImpl)).toEqual({ status: "unconfigured" });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("reports a failure when the gateway refuses", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    const spend = await loadGatewaySpend(MONTHS, env, async () => jsonResponse({ error: "nope" }, 401));
    expect(spend).toEqual({ status: "failed" });
  });
});

describe("loadElevenLabsSpend", () => {
  const env = { ELEVENLABS_API_KEY: "fake-elevenlabs-key", AVEIA_ELEVENLABS_KEY_NAMES: "STT Aveia" };
  const time = [Date.UTC(2026, 9, 1), Date.UTC(2026, 10, 1), Date.UTC(2026, 11, 1)];

  it("turns the key's cents into dollars and minutes into hours", async () => {
    const requests: URL[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      requests.push(parsed);
      const metric = parsed.searchParams.get("metric");
      const aveia = metric === "fiat_units_spent" ? [875.7, 14506.9, 599] : [120, 39564, 1633.8];
      return jsonResponse({ time, usage: { "STT Aveia": aveia, "Another team": [1, 2, 3] } });
    });
    const spend = await loadElevenLabsSpend(MONTHS, env, fetchImpl, NOW);
    expect(spend.status).toBe("ok");
    if (spend.status !== "ok") return;
    expect(spend.usd["2026-11"]).toBeCloseTo(145.069, 3);
    expect(spend.usd["2026-10"]).toBeCloseTo(8.757, 3);
    expect(spend.hours?.["2026-11"]).toBeCloseTo(659.4, 1);
    expect(requests.map((request) => request.searchParams.get("breakdown_type"))).toEqual(["all_api_keys", "all_api_keys"]);
    expect(requests[0]?.searchParams.get("start_unix")).toBe(String(Date.UTC(2026, 9, 1)));
    expect(requests[0]?.searchParams.get("end_unix")).toBe(String(NOW.getTime()));
  });

  it("shows zero for months where the key did not spend", async () => {
    const spend = await loadElevenLabsSpend(MONTHS, env, async () => jsonResponse({ time, usage: { "Another team": [1, 2, 3] } }), NOW);
    expect(spend).toEqual({ status: "ok", usd: { "2026-10": 0, "2026-11": 0, "2026-12": 0 }, hours: { "2026-10": 0, "2026-11": 0, "2026-12": 0 } });
  });

  it("reports a failure on an unexpected answer", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await loadElevenLabsSpend(MONTHS, env, async () => jsonResponse({ detail: "missing_permissions" }), NOW)).toEqual({ status: "failed" });
  });
});

describe("loadRecentSpend", () => {
  const env = {
    AI_GATEWAY_API_KEY: "fake-gateway-key",
    AVEIA_GATEWAY_KEY_NAMES: "aveia,aveia-ditado",
    ELEVENLABS_API_KEY: "fake-elevenlabs-key",
    AVEIA_ELEVENLABS_KEY_NAMES: "STT Aveia",
  };
  const friday = new Date("2026-12-04T12:00:00Z");

  it("sums both providers from the start date until now, the transcription by day", async () => {
    const requests: URL[] = [];
    const fetchImpl = vi.fn(async (url: string) => {
      const parsed = new URL(url);
      requests.push(parsed);
      if (parsed.hostname === "ai-gateway.vercel.sh") {
        return jsonResponse({ results: [{ api_key_name: "aveia", total_cost: 2 }, { api_key_name: "aveia-ditado", total_cost: "1" }, { api_key_name: "another-feature", total_cost: 50 }] });
      }
      return jsonResponse({ time: [Date.UTC(2026, 10, 19), Date.UTC(2026, 10, 20)], usage: { "STT Aveia": [100, 250], "Another team": [999, 999] } });
    });
    expect(await loadRecentSpend("2026-11-19", env, fetchImpl, friday)).toBeCloseTo(6.5, 6);
    const gateway = requests.find((request) => request.hostname === "ai-gateway.vercel.sh");
    const elevenLabs = requests.find((request) => request.hostname === "api.elevenlabs.io");
    expect([gateway?.searchParams.get("start_date"), gateway?.searchParams.get("end_date")]).toEqual(["2026-11-19", "2026-12-04"]);
    expect(elevenLabs?.searchParams.get("aggregation_interval")).toBe("day");
    expect(elevenLabs?.searchParams.get("metric")).toBe("fiat_units_spent");
    expect(elevenLabs?.searchParams.get("start_unix")).toBe(String(Date.UTC(2026, 10, 19)));
    expect(elevenLabs?.searchParams.get("end_unix")).toBe(String(friday.getTime()));
  });

  it("gives up without both providers configured", async () => {
    const fetchImpl = vi.fn();
    expect(await loadRecentSpend("2026-11-19", { ...env, ELEVENLABS_API_KEY: "" }, fetchImpl, friday)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("gives up when a provider refuses", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await loadRecentSpend("2026-11-19", env, async () => jsonResponse({ error: "nope" }, 401), friday)).toBeNull();
  });
});

describe("buildUsageRows", () => {
  const activity = [
    { month: "2026-10", meetings: 0, meetingHours: 0, activePeople: 0 },
    { month: "2026-11", meetings: 383, meetingHours: 282.9, activePeople: 17 },
    { month: "2026-12", meetings: 32, meetingHours: 16.8, activePeople: 13 },
  ];

  it("adds both providers into the total and drops the empty months before the first use", () => {
    const rows = buildUsageRows(
      MONTHS,
      activity,
      { status: "ok", usd: { "2026-10": 0, "2026-11": 50.24, "2026-12": 1.23 } },
      { status: "ok", usd: { "2026-10": 0, "2026-11": 145.07, "2026-12": 5.99 }, hours: { "2026-11": 659.4, "2026-12": 27.2 } },
    );
    expect(rows.map((row) => row.key)).toEqual(["2026-11", "2026-12"]);
    expect(rows[0]?.totalUsd).toBeCloseTo(195.31, 2);
    expect(rows[1]?.elevenLabsHours).toBe(27.2);
    expect(rows[1]?.isCurrent).toBe(true);
  });

  it("leaves the total empty when one provider is missing", () => {
    const rows = buildUsageRows(MONTHS, activity, { status: "ok", usd: { "2026-11": 50.24 } }, { status: "failed" });
    expect(rows[0]?.gatewayUsd).toBe(50.24);
    expect(rows[0]?.elevenLabsUsd).toBeNull();
    expect(rows[0]?.totalUsd).toBeNull();
  });

  it("keeps the current month when nothing happened yet", () => {
    const empty = activity.map((entry) => ({ ...entry, meetings: 0, meetingHours: 0, activePeople: 0 }));
    const rows = buildUsageRows(MONTHS, empty, { status: "unconfigured" }, { status: "unconfigured" });
    expect(rows.map((row) => row.key)).toEqual(["2026-12"]);
  });
});

describe("summarizeUsage", () => {
  const activity = [
    { month: "2026-10", meetings: 0, meetingHours: 0, activePeople: 0 },
    { month: "2026-11", meetings: 241, meetingHours: 180, activePeople: 33 },
    { month: "2026-12", meetings: 12, meetingHours: 6, activePeople: 9 },
  ];
  const audience = { everActive: 37, activeLastWeek: 20, activeLastMonth: 34 };
  const gateway = { status: "ok" as const, usd: { "2026-11": 49.1, "2026-12": 1.84 } };
  const elevenLabs = { status: "ok" as const, usd: { "2026-11": 142.6, "2026-12": 7.1 } };
  const strip = (text: string) => text.replace(/\u00a0/g, " ");

  it("formats the month tiles, the own key count and the newest month first", () => {
    const recent = { usd: 21, businessDays: 10.5 };
    const summary = summarizeUsage({ rows: buildUsageRows(MONTHS, activity, gateway, elevenLabs), audience, ownKey: 6, gateway, elevenLabs, recent, now: NOW });
    expect(summary.warning).toBeNull();
    expect(summary.tiles.map((tile) => [tile.label, strip(tile.value), tile.detail])).toEqual([
      ["Gasto do mês", "US$ 8,94", "dezembro, até hoje"],
      ["Previsão do mês", "US$ 50", "dezembro inteiro, no ritmo atual"],
      ["Reuniões do mês", "12", "dezembro, até hoje"],
      ["Ativas, 30 dias", "34", "37 já usaram o ZumZum"],
      ["Chave própria", "6", "de 34 ativas"],
    ]);
    expect(summary.columns).toEqual(USAGE_COLUMNS);
    expect(summary.rows.map((row) => [row.month, row.current, strip(row.total), row.meetings])).toEqual([
      ["Dezembro 2026", true, "US$ 8,94", "12"],
      ["Novembro 2026", false, "US$ 191,70", "241"],
    ]);
  });

  it("puts the money tiles first and leaves the forecast blank without the recent pace", () => {
    const summary = summarizeUsage({ rows: buildUsageRows(MONTHS, activity, gateway, elevenLabs), audience, ownKey: 6, gateway, elevenLabs, recent: { usd: null, businessDays: 10.5 }, now: NOW });
    expect(summary.tiles.map((tile) => tile.group)).toEqual(["cost", "cost", "usage", "usage", "usage"]);
    expect(summary.tiles[1]?.value).toBe("—");
  });

  it("says which source it could not read and leaves its money blank", () => {
    const summary = summarizeUsage({ rows: buildUsageRows(MONTHS, activity, gateway, { status: "failed" }), audience, ownKey: 0, gateway, elevenLabs: { status: "failed" }, recent: { usd: 21, businessDays: 10.5 }, now: NOW });
    expect(summary.warning).toBe("Não consegui ler o gasto da ElevenLabs agora. Tente de novo em alguns minutos.");
    expect(summary.tiles[0]?.value).toBe("—");
    expect(summary.tiles[1]?.value).toBe("—");
    expect(summary.rows[0]?.transcription).toBe("—");
  });
});
