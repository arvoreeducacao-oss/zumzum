export type UsageMonth = { key: string; label: string; startDate: string; endDate: string; isCurrent: boolean };

const MONTH_LABEL = new Intl.DateTimeFormat("pt-BR", { month: "long", year: "numeric", timeZone: "UTC" });

function isoDay(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function recentMonths(count: number, now: Date = new Date()): UsageMonth[] {
  const today = isoDay(now);
  return Array.from({ length: count }, (_, index) => {
    const offset = count - 1 - index;
    const first = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - offset, 1));
    const last = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 0));
    const lastDay = isoDay(last);
    return {
      key: isoDay(first).slice(0, 7),
      label: capitalize(MONTH_LABEL.format(first).replace(" de ", " ")),
      startDate: isoDay(first),
      endDate: lastDay < today ? lastDay : today,
      isCurrent: offset === 0,
    };
  });
}
