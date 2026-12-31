import { z } from "zod";

export const THERMOMETER_LEVELS = ["calm", "attention", "risk"] as const;
export const THERMOMETER_SIGNAL_KINDS = ["complaint", "risk", "good"] as const;

export type ThermometerLevel = (typeof THERMOMETER_LEVELS)[number];
export type ThermometerSignalKind = (typeof THERMOMETER_SIGNAL_KINDS)[number];
export type ThermometerSignal = { kind: ThermometerSignalKind; text: string };
export type Thermometer = { level: ThermometerLevel; reason: string; signals: ThermometerSignal[] };

export const THERMOMETER_LEVEL_LABELS: Record<ThermometerLevel, string> = {
  calm: "Tranquila",
  attention: "Pede atenção",
  risk: "Risco",
};

export const THERMOMETER_SIGNAL_GROUPS: { kind: ThermometerSignalKind; title: string }[] = [
  { kind: "risk", title: "Pode virar problema" },
  { kind: "complaint", title: "Reclamações" },
  { kind: "good", title: "Sinais bons" },
];

export const THERMOMETER_LIMITS = { reasonChars: 300, signals: 12, signalChars: 400 };

export const thermometerOutputSchema = z.object({
  level: z
    .enum(THERMOMETER_LEVELS)
    .describe("risk quando algo pode estragar a relação se ninguém agir; attention quando há insatisfação que dá para resolver; calm quando não há insatisfação."),
  reason: z.string().describe("Uma frase que explica o nível."),
  signals: z
    .array(
      z.object({
        kind: z
          .enum(THERMOMETER_SIGNAL_KINDS)
          .describe("complaint para insatisfação dita em voz alta; risk para o que pode virar problema depois; good para elogio ou sinal de relação saudável."),
        text: z.string().describe("O sinal em uma frase, dizendo quem disse."),
      }),
    )
    .describe("Os sinais que sustentam o nível. Lista vazia quando a conversa não mostrou nenhum."),
});

export const THERMOMETER_PROMPT_RULES = [
  "Este modelo pede o termômetro da conversa, no campo thermometer.",
  "Julgue pelo que a outra parte disse e pelo jeito como disse. A outra parte é quem não é do time de quem gravou.",
  "Use level risk quando algo pode estragar a relação se ninguém agir: ameaça de sair ou cancelar, reclamação repetida, promessa quebrada, dinheiro ou contrato em jogo, prazo perdido ou pedido para falar com a chefia.",
  "Use level attention quando há insatisfação que dá para resolver. Use level calm quando não há insatisfação.",
  "Em reason, escreva uma frase que explica o nível.",
  "Em signals, complaint é insatisfação dita em voz alta; risk é o que pode virar problema depois, com o porquê; good é elogio ou sinal de relação saudável. Cada sinal vai em uma frase e diz quem disse.",
  "Não invente sinal que a conversa não sustenta. Sem nenhum sinal, devolva a lista vazia e o level calm.",
];

function cleanText(value: unknown, maxChars: number): string {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/g, " ").trim().replace(/^[-*•]\s+/, "").slice(0, maxChars);
}

function isLevel(value: unknown): value is ThermometerLevel {
  return typeof value === "string" && (THERMOMETER_LEVELS as readonly string[]).includes(value);
}

function isSignalKind(value: unknown): value is ThermometerSignalKind {
  return typeof value === "string" && (THERMOMETER_SIGNAL_KINDS as readonly string[]).includes(value);
}

export function parseThermometer(raw: unknown): Thermometer | null {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return null;
  const record = raw as Record<string, unknown>;
  if (!isLevel(record.level)) return null;
  const signals: ThermometerSignal[] = [];
  const seen = new Set<string>();
  for (const entry of Array.isArray(record.signals) ? record.signals : []) {
    if (typeof entry !== "object" || entry === null) continue;
    const signal = entry as Record<string, unknown>;
    if (!isSignalKind(signal.kind)) continue;
    const text = cleanText(signal.text, THERMOMETER_LIMITS.signalChars);
    const key = `${signal.kind}:${text.toLowerCase()}`;
    if (!text || seen.has(key)) continue;
    seen.add(key);
    signals.push({ kind: signal.kind, text });
    if (signals.length >= THERMOMETER_LIMITS.signals) break;
  }
  return { level: record.level, reason: cleanText(record.reason, THERMOMETER_LIMITS.reasonChars), signals };
}

export function thermometerLevelOf(raw: unknown): ThermometerLevel | null {
  if (typeof raw !== "object" || raw === null) return null;
  const level = (raw as Record<string, unknown>).level;
  return isLevel(level) ? level : null;
}

export function thermometerHeading(level: ThermometerLevel): string {
  return `Termômetro: ${THERMOMETER_LEVEL_LABELS[level]}`;
}

export function thermometerGroups(thermometer: Thermometer): { kind: ThermometerSignalKind; title: string; items: string[] }[] {
  return THERMOMETER_SIGNAL_GROUPS.map((group) => ({
    ...group,
    items: thermometer.signals.filter((signal) => signal.kind === group.kind).map((signal) => signal.text),
  })).filter((group) => group.items.length > 0);
}

export function thermometerMarkdownLines(thermometer: Thermometer): string[] {
  const lines = [`## ${thermometerHeading(thermometer.level)}`];
  if (thermometer.reason) lines.push("", thermometer.reason);
  for (const group of thermometerGroups(thermometer)) {
    lines.push("", `### ${group.title}`, ...group.items.map((item) => `- ${item}`));
  }
  return lines;
}
