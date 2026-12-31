import type { AiKeyStatus } from "./ai-keys";
import { dayMonthLabel, dayMonthTimeLabel } from "./format";

export type AiKeyChip = { label: string; on: boolean; warn?: boolean };

export function aiKeySettingsStatus(status: Pick<AiKeyStatus, "available" | "state">): AiKeyChip {
  if (!status.available) return { label: "Indisponível", on: false };
  if (status.state === "ok") return { label: "Usando a sua chave", on: true };
  if (status.state === "failed") return { label: "Sua chave falhou", on: false, warn: true };
  return { label: "Falta configurar", on: false, warn: true };
}

export function aiKeyNeedsAttention(status: Pick<AiKeyStatus, "available" | "state">): boolean {
  return status.available && status.state !== "ok";
}

export function aiKeyDetail(status: Pick<AiKeyStatus, "suffix" | "savedAt" | "lastUsedAt">): string {
  const saved = `Chave terminada em ${status.suffix ?? ""}, salva em ${status.savedAt ? dayMonthLabel(status.savedAt) : "—"}.`;
  const used = status.lastUsedAt ? ` A última nota usou essa chave em ${dayMonthTimeLabel(status.lastUsedAt)}.` : " Ela vai ser usada na próxima nota.";
  return saved + used;
}

export function aiKeyFailedTitle(status: Pick<AiKeyStatus, "failedAt">): string {
  return status.failedAt ? `Sua chave parou de funcionar em ${dayMonthTimeLabel(status.failedAt)}` : "Sua chave parou de funcionar";
}

export function aiKeyFailedText(status: Pick<AiKeyStatus, "failure" | "failedNotes">): string {
  const lost = "Nenhuma nota se perdeu.";
  const since =
    status.failedNotes === 0 ? lost : `Desde então, ${status.failedNotes === 1 ? "1 nota saiu" : `${status.failedNotes} notas saíram`} sem a sua chave. ${lost}`;
  return status.failure ? `${status.failure.text} ${since}` : since;
}

export function aiKeyFixHint(status: Pick<AiKeyStatus, "suffix" | "failure">): string {
  const saved = `A chave salva termina em ${status.suffix ?? ""}.`;
  if (status.failure?.code === "invalid" || status.failure?.code === "workspace") return `${saved} Crie uma chave nova no console e cole aqui.`;
  if (status.failure?.code === "credits") return `${saved} Com créditos na conta da Anthropic, ela volta a funcionar sozinha na próxima nota.`;
  return `${saved} O ZumZum tenta de novo com ela na próxima nota.`;
}
