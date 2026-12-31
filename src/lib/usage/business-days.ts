const DAY_MS = 86_400_000;

const FIXED_HOLIDAYS = ["01-01", "04-21", "05-01", "09-07", "10-12", "11-02", "11-15", "11-20", "12-25"];
const DAYS_FROM_EASTER = [-48, -47, -2, 60];

export function isoDay(dayStart: number): string {
  return new Date(dayStart).toISOString().slice(0, 10);
}

export function easterSunday(year: number): number {
  const golden = year % 19;
  const century = Math.floor(year / 100);
  const yearInCentury = year % 100;
  const moonCorrection = Math.floor((century - Math.floor((century + 8) / 25) + 1) / 3);
  const epact = (19 * golden + century - Math.floor(century / 4) - moonCorrection + 15) % 30;
  const weekdayOffset = (32 + 2 * (century % 4) + 2 * Math.floor(yearInCentury / 4) - epact - (yearInCentury % 4)) % 7;
  const lateCorrection = Math.floor((golden + 11 * epact + 22 * weekdayOffset) / 451);
  const monthAndDay = epact + weekdayOffset - 7 * lateCorrection + 114;
  return Date.UTC(year, Math.floor(monthAndDay / 31) - 1, (monthAndDay % 31) + 1);
}

const holidaysByYear = new Map<number, Set<string>>();

export function holidaysOf(year: number): Set<string> {
  const cached = holidaysByYear.get(year);
  if (cached) return cached;
  const easter = easterSunday(year);
  const holidays = new Set([...FIXED_HOLIDAYS.map((day) => `${year}-${day}`), ...DAYS_FROM_EASTER.map((offset) => isoDay(easter + offset * DAY_MS))]);
  holidaysByYear.set(year, holidays);
  return holidays;
}

export function isBusinessDay(dayStart: number): boolean {
  const date = new Date(dayStart);
  const weekDay = date.getUTCDay();
  return weekDay !== 0 && weekDay !== 6 && !holidaysOf(date.getUTCFullYear()).has(isoDay(dayStart));
}

function startOfDay(now: Date): number {
  return Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate());
}

export function monthBusinessDays(now: Date): { elapsed: number; total: number } {
  const year = now.getUTCFullYear();
  const month = now.getUTCMonth();
  const daysInMonth = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const businessDayStarts = Array.from({ length: daysInMonth }, (_, index) => Date.UTC(year, month, index + 1)).filter(isBusinessDay);
  const elapsed = businessDayStarts.reduce((sum, start) => sum + Math.min(Math.max((now.getTime() - start) / DAY_MS, 0), 1), 0);
  return { elapsed, total: businessDayStarts.length };
}

export function recentBusinessDays(now: Date, fullDays: number): { startDate: string; days: number } {
  const today = startOfDay(now);
  const todayFraction = isBusinessDay(today) ? (now.getTime() - today) / DAY_MS : 0;
  let start = today;
  let counted = 0;
  while (counted < fullDays) {
    start -= DAY_MS;
    if (isBusinessDay(start)) counted += 1;
  }
  return { startDate: isoDay(start), days: fullDays + todayFraction };
}
