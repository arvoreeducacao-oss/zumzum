import { clockTime, relativeDayPrefix, shortDayLabel } from "./format";
import { type SettingsItemSlug, settingsItem } from "./settings-items";

const PHONE_LABELS: Partial<Record<SettingsItemSlug, string>> = {
  compartilhar: "Quem vê ao terminar",
  celular: "Gravador do celular",
};

export function phoneSettingsLabel(slug: SettingsItemSlug): string {
  return PHONE_LABELS[slug] ?? settingsItem(slug).label;
}

export function lastSeenLabel(moments: (string | null)[], now: Date): string | null {
  const last = moments
    .filter((moment) => moment !== null)
    .sort()
    .at(-1);
  if (!last) return null;
  const day = relativeDayPrefix(last, now);
  return day ? `Visto ${day.toLowerCase()}, ${clockTime(last)}` : `Visto em ${shortDayLabel(last, now)}`;
}

export function otherBrowsers(total: number, thisPhoneIsLinked: boolean): number {
  return Math.max(0, thisPhoneIsLinked ? total - 1 : total);
}
