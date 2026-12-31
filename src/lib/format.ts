const TIME_ZONE = process.env.NEXT_PUBLIC_AVEIA_TIMEZONE || "America/Sao_Paulo";

function partsOf(date: Date): { key: string; year: string; weekday: string; day: string; month: string; hour: number; time: string } {
  const formatter = new Intl.DateTimeFormat("pt-BR", {
    timeZone: TIME_ZONE,
    weekday: "long",
    day: "numeric",
    month: "long",
    year: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const lookup: Record<string, string> = {};
  for (const part of formatter.formatToParts(date)) lookup[part.type] = part.value;
  const year = lookup.year ?? "";
  const month = lookup.month ?? "";
  const day = lookup.day ?? "";
  return {
    key: `${year}-${month}-${day}`,
    year,
    weekday: (lookup.weekday ?? "").replace("-feira", ""),
    day,
    month,
    hour: Number(lookup.hour ?? "0"),
    time: `${lookup.hour ?? "00"}:${lookup.minute ?? "00"}`,
  };
}

function capitalize(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

export function dayKey(iso: string): string {
  return partsOf(new Date(iso)).key;
}

const WEEK = ["segunda", "terça", "quarta", "quinta", "sexta", "sábado", "domingo"];

export function weekdayParts(date: Date): { key: string; name: string; day: string; index: number } {
  const { key, weekday, day } = partsOf(date);
  return { key, name: weekday, day, index: Math.max(0, WEEK.indexOf(weekday)) };
}

export function relativeDayPrefix(iso: string, now: Date = new Date()): string | null {
  const key = partsOf(new Date(iso)).key;
  if (key === partsOf(now).key) return "Hoje";
  if (key === partsOf(new Date(now.getTime() - 24 * 60 * 60 * 1000)).key) return "Ontem";
  return null;
}

export function dayLabel(iso: string, now: Date = new Date()): string {
  const parts = partsOf(new Date(iso));
  const body = `${parts.weekday} ${parts.day} de ${parts.month}`;
  const prefix = relativeDayPrefix(iso, now);
  return prefix ? `${prefix}, ${body}` : capitalize(body);
}

export function shortDayLabel(iso: string, now: Date = new Date()): string {
  const prefix = relativeDayPrefix(iso, now);
  if (prefix) return prefix;
  const parts = partsOf(new Date(iso));
  const body = `${parts.day} de ${parts.month.slice(0, 3)}`;
  return parts.year === partsOf(now).year ? body : `${body} de ${parts.year}`;
}

const ONE_DAY_MILLISECONDS = 24 * 60 * 60 * 1000;
const NEAR_DAY_LABELS: [number, string][] = [
  [0, "Hoje"],
  [1, "Amanhã"],
  [-1, "Ontem"],
];

export function agendaDayParts(date: Date, now: Date = new Date()): { day: string; month: string; label: string } {
  const parts = partsOf(date);
  const near = NEAR_DAY_LABELS.find(([offset]) => partsOf(new Date(now.getTime() + offset * ONE_DAY_MILLISECONDS)).key === parts.key);
  return { day: parts.day, month: parts.month, label: near ? near[1] : capitalize(parts.weekday) };
}

export function startsInLabel(startsAt: string, now: Date = new Date()): string {
  const minutes = Math.ceil((Date.parse(startsAt) - now.getTime()) / 60000);
  if (minutes <= 0) return "Agora";
  if (minutes < 60) return `Em ${minutes} min`;
  return `Em ${Math.floor(minutes / 60)} h`;
}

export function meetingStartLabel(startsAt: string, now: Date = new Date()): { lead: string; detail: string | null } {
  const parts = partsOf(new Date(startsAt));
  const minutes = Math.ceil((Date.parse(startsAt) - now.getTime()) / 60000);
  if (minutes <= 0) return { lead: `Começou às ${parts.time}`, detail: null };
  if (parts.key === partsOf(now).key) return { lead: `Começa às ${parts.time}`, detail: minutes < 60 ? `em ${minutes} min` : `em ${Math.floor(minutes / 60)} h` };
  if (parts.key === partsOf(new Date(now.getTime() + ONE_DAY_MILLISECONDS)).key) return { lead: `Começa amanhã às ${parts.time}`, detail: null };
  return { lead: `Começa em ${parts.day} de ${parts.month}, às ${parts.time}`, detail: null };
}

export function dayMonthLabel(iso: string): string {
  const parts = partsOf(new Date(iso));
  return `${parts.day} de ${parts.month}`;
}

export function dayMonthTimeLabel(iso: string): string {
  const parts = partsOf(new Date(iso));
  return `${parts.day} de ${parts.month}, às ${parts.time}`;
}

export function clockTime(iso: string): string {
  return partsOf(new Date(iso)).time;
}

export function speakerLabel(line: { speaker: string; source?: string }): string {
  const speaker = line.speaker || "Pessoa não identificada";
  return line.source === "chat" ? `${speaker} no chat` : speaker;
}

export function transcriptToPlainText(title: string, lines: { speaker: string; at: string; text: string; source?: string }[]): string {
  const blocks = lines.map((line) => `${speakerLabel(line)} (${clockTime(line.at)})\n${line.text}`);
  return [`# ${title || "Sem título"}`, ...blocks].join("\n\n");
}

export function durationLabel(seconds: number): string {
  const minutes = Math.max(1, Math.round(seconds / 60));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  return rest === 0 ? `${hours} h` : `${hours} h ${rest} min`;
}

export function whenLabel(iso: string, now: Date = new Date()): string {
  const parts = partsOf(new Date(iso));
  const date = parts.year === partsOf(now).year ? `${parts.day} de ${parts.month}` : `${parts.day} de ${parts.month} de ${parts.year}`;
  return `${relativeDayPrefix(iso, now) ?? date}, ${parts.time}`;
}

export function whenChip(iso: string, seconds: number, now: Date = new Date()): string {
  const duration = seconds > 0 ? ` · ${durationLabel(seconds)}` : "";
  return `${whenLabel(iso, now)}${duration}`;
}

export function greeting(now: Date = new Date()): string {
  const hour = partsOf(now).hour;
  if (hour < 5) return "Boa noite";
  if (hour < 12) return "Bom dia";
  if (hour < 18) return "Boa tarde";
  return "Boa noite";
}

export function elapsedClock(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const minutes = Math.floor((safe % 3600) / 60);
  const seconds = safe % 60;
  const secondsPart = String(seconds).padStart(2, "0");
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${secondsPart}` : `${minutes}:${secondsPart}`;
}

const SELF_LABELS = new Set(["você", "voce", "you"]);

export function peopleSummary(speakers: string[], limit: number = 3): string {
  const firstNames = speakers.map((speaker) =>
    SELF_LABELS.has(speaker.trim().toLowerCase()) ? "Você" : (speaker.trim().split(/\s+/)[0] ?? speaker),
  );
  const unique = [...new Set(firstNames)];
  if (unique.length === 0) return "";
  if (unique.length === 1) return unique[0] ?? "";
  if (unique.length <= limit) return `${unique.slice(0, -1).join(", ")} e ${unique[unique.length - 1]}`;
  return `${unique.slice(0, limit).join(", ")} e mais ${unique.length - limit}`;
}

export function countLabel(count: number, singular: string, plural: string): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

export function dayBounds(now: Date = new Date()): { from: Date; to: Date } {
  const formatter = new Intl.DateTimeFormat("en-CA", {
    timeZone: TIME_ZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hourCycle: "h23",
  });
  const lookup: Record<string, number> = {};
  for (const part of formatter.formatToParts(now)) lookup[part.type] = Number(part.value);
  const year = lookup.year ?? 1970;
  const month = (lookup.month ?? 1) - 1;
  const day = lookup.day ?? 1;
  const wallClock = Date.UTC(year, month, day, lookup.hour ?? 0, lookup.minute ?? 0, lookup.second ?? 0);
  const offset = wallClock - Math.floor(now.getTime() / 1000) * 1000;
  const from = new Date(Date.UTC(year, month, day) - offset);
  return { from, to: new Date(from.getTime() + 24 * 60 * 60 * 1000) };
}
