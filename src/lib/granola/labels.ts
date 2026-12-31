import { countLabel } from "@/lib/format";
import type { GranolaImport } from "./imports";

const MONTHS = ["jan", "fev", "mar", "abr", "mai", "jun", "jul", "ago", "set", "out", "nov", "dez"];
const SECONDS_PER_MEETING = 0.65;
const TIME_ZONE = "America/Sao_Paulo";

function dateParts(iso: string): { day: string; month: number; year: string } | null {
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) return null;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: TIME_ZONE, day: "2-digit", month: "2-digit", year: "numeric" }).formatToParts(date);
  const pick = (type: string) => parts.find((part) => part.type === type)?.value ?? "";
  return { day: pick("day"), month: Number(pick("month")), year: pick("year") };
}

function monthYear(iso: string): string {
  const parts = dateParts(iso);
  return parts ? `${MONTHS[parts.month - 1]}/${parts.year}` : "";
}

export function fullDate(iso: string): string {
  const parts = dateParts(iso);
  return parts ? `${parts.day}/${String(parts.month).padStart(2, "0")}/${parts.year}` : "";
}

export function granolaRange(oldest: string | null, newest: string | null, freePlan: boolean): string {
  if (!oldest || !newest) return "";
  if (freePlan) return `de ${fullDate(oldest).slice(0, 5)} a ${fullDate(newest)}`;
  const from = monthYear(oldest);
  const to = monthYear(newest);
  return from === to ? `em ${from}` : `de ${from} a ${to}`;
}

export function granolaPlanWarning(freePlan: boolean, transcripts: boolean): string | null {
  if (freePlan && !transcripts) return "No plano grátis, o Granola só mostra os últimos 30 dias e não entrega a transcrição.";
  if (freePlan) return "No plano grátis, o Granola só mostra os últimos 30 dias.";
  if (!transcripts) return "Esta conta do Granola não entrega a transcrição. Vêm o resumo e as anotações.";
  return null;
}

export function copyEstimate(meetings: number): string {
  const seconds = meetings * SECONDS_PER_MEETING;
  if (seconds < 60) return "menos de um minuto";
  const minutes = Math.round(seconds / 60);
  return minutes <= 1 ? "cerca de um minuto" : `uns ${minutes} minutos`;
}

export type GranolaHomeNotice = { kind: "invite" } | { kind: "stopped"; title: string; connected: boolean };

export function granolaHomeNotice(current: Pick<GranolaImport, "state" | "error" | "total" | "copied" | "connected"> | null): GranolaHomeNotice | null {
  if (!current) return { kind: "invite" };
  if (current.state !== "stopped" || current.error === "paused") return null;
  const title = current.total > 0 ? `A cópia do Granola parou em ${current.copied} de ${countLabel(current.total, "reunião", "reuniões")}` : "A cópia do Granola parou";
  return { kind: "stopped", title, connected: current.connected };
}
