import { describe, expect, it } from "vitest";
import { buildNoteMarkdown } from "@/lib/note-markdown";
import { buildNotesPrompt } from "@/lib/notes/prompt";
import { modelOutputSchema, modelOutputWithThermometerSchema, notesToPlainText, parseGeneratedNotes, renameInNotes } from "@/lib/notes/schema";
import { parseThermometer, THERMOMETER_LIMITS, thermometerLevelOf } from "@/lib/notes/thermometer";

const sections = [
  { title: "O que a outra parte trouxe", instruction: "Os assuntos." },
  { title: "Combinados", instruction: "Quem faz o quê." },
];

const partnerTemplate = { name: "Conversa com parceiro", context: "Conversa com parceiro.", sections, thermometer: true };
const plainTemplate = { name: "Reunião de time", context: "Reunião de trabalho.", sections };

const rawNotes = {
  summary: "O parceiro reclamou do atraso nos repasses.",
  sections: [
    { title: "O que a outra parte trouxe", items: [{ text: "Repasse de outubro atrasou.", fromMyNotes: false }] },
    { title: "Combinados", items: [{ text: "**Lia** confere o repasse até sexta.", fromMyNotes: false }] },
  ],
  thermometer: {
    level: "risk",
    reason: "O parceiro disse que pode sair se o repasse atrasar de novo.",
    signals: [
      { kind: "risk", text: "Pedro disse que pode sair se o repasse atrasar de novo." },
      { kind: "complaint", text: "Pedro reclamou que ninguém responde os e-mails." },
      { kind: "good", text: "Pedro elogiou o novo painel de vendas." },
    ],
  },
};

describe("termômetro da conversa", () => {
  it("guarda o termômetro quando o modelo de nota pede", () => {
    const parsed = parseGeneratedNotes(rawNotes, partnerTemplate, "fake-model");
    expect(parsed.thermometer).toEqual(rawNotes.thermometer);
  });

  it("ignora o termômetro quando o modelo de nota não pede", () => {
    const parsed = parseGeneratedNotes(rawNotes, plainTemplate, "fake-model");
    expect(parsed.thermometer).toBeUndefined();
    expect(parsed.summary).toBe(rawNotes.summary);
  });

  it("a nota sai mesmo quando o termômetro vem quebrado ou não vem", () => {
    const broken = parseGeneratedNotes({ ...rawNotes, thermometer: { level: "fervendo", reason: "x", signals: [] } }, partnerTemplate, "fake-model");
    expect(broken.thermometer).toBeUndefined();
    expect(broken.sections[1]?.items).toHaveLength(1);
    const missing = parseGeneratedNotes({ summary: rawNotes.summary, sections: rawNotes.sections }, partnerTemplate, "fake-model");
    expect(missing.thermometer).toBeUndefined();
    expect(parseGeneratedNotes({ ...rawNotes, thermometer: "risk" }, partnerTemplate, "fake-model").thermometer).toBeUndefined();
  });

  it("descarta sinal de tipo desconhecido, vazio ou repetido e corta o tamanho", () => {
    const parsed = parseThermometer({
      level: "attention",
      reason: "r".repeat(1000),
      signals: [
        { kind: "complaint", text: "  - Pedro reclamou   do prazo.  " },
        { kind: "complaint", text: "Pedro reclamou do prazo." },
        { kind: "ameaca", text: "Não devia entrar." },
        { kind: "good", text: "   " },
        { kind: "risk", text: "x".repeat(1000) },
        "solto",
        null,
      ],
    });
    expect(parsed?.level).toBe("attention");
    expect(parsed?.reason).toHaveLength(THERMOMETER_LIMITS.reasonChars);
    expect(parsed?.signals.map((signal) => signal.kind)).toEqual(["complaint", "risk"]);
    expect(parsed?.signals[0]?.text).toBe("Pedro reclamou do prazo.");
    expect(parsed?.signals[1]?.text).toHaveLength(THERMOMETER_LIMITS.signalChars);
  });

  it("guarda no máximo 12 sinais", () => {
    const signals = Array.from({ length: 20 }, (_, index) => ({ kind: "complaint", text: `Reclamação ${index}.` }));
    expect(parseThermometer({ level: "attention", reason: "", signals })?.signals).toHaveLength(THERMOMETER_LIMITS.signals);
  });

  it("lê o nível só quando ele é conhecido", () => {
    expect(thermometerLevelOf({ level: "calm" })).toBe("calm");
    expect(thermometerLevelOf({ level: "quente" })).toBeNull();
    expect(thermometerLevelOf(undefined)).toBeNull();
  });

  it("o prompt traz as regras do termômetro só quando o modelo de nota pede", () => {
    const base = { myNotes: "", transcript: [{ speaker: "Pedro", text: "Assim não dá.", at: "2026-11-03T10:00:30.000Z" }], startedAt: new Date("2026-11-03T10:00:00.000Z") };
    const withThermometer = buildNotesPrompt({ ...base, title: "Conversa", template: partnerTemplate });
    const without = buildNotesPrompt({ ...base, title: "Conversa", template: plainTemplate });
    expect(withThermometer).toContain("<termometro_da_conversa>");
    expect(withThermometer).toContain("por fim o termômetro");
    expect(without).not.toContain("termometro");
    expect(without).toContain("por fim as tarefas");
  });

  it("a saída estruturada só exige o termômetro na versão que pede", () => {
    const withoutThermometer = { title: "t", summary: "s", sections: [], tasks: [] };
    expect(modelOutputSchema.safeParse(withoutThermometer).success).toBe(true);
    expect(modelOutputWithThermometerSchema.safeParse(withoutThermometer).success).toBe(false);
    expect(modelOutputWithThermometerSchema.safeParse({ ...withoutThermometer, thermometer: rawNotes.thermometer }).success).toBe(true);
  });

  it("aparece no texto copiado e no markdown, com os grupos na ordem certa", () => {
    const parsed = parseGeneratedNotes(rawNotes, partnerTemplate, "fake-model");
    const expected = [
      "## Termômetro: Risco",
      "",
      "O parceiro disse que pode sair se o repasse atrasar de novo.",
      "",
      "### Pode virar problema",
      "- Pedro disse que pode sair se o repasse atrasar de novo.",
      "",
      "### Reclamações",
      "- Pedro reclamou que ninguém responde os e-mails.",
      "",
      "### Sinais bons",
      "- Pedro elogiou o novo painel de vendas.",
    ].join("\n");
    expect(notesToPlainText("Conversa com a distribuidora", parsed)).toContain(`O parceiro reclamou do atraso nos repasses.\n\n${expected}\n\n## O que a outra parte trouxe`);
    expect(buildNoteMarkdown("Conversa com a distribuidora", { generated: parsed, myNotes: "" }, false)).toContain(`O parceiro reclamou do atraso nos repasses.\n\n${expected}\n\n## O que a outra parte trouxe`);
  });

  it("pula grupo vazio e motivo vazio no texto", () => {
    const parsed = parseGeneratedNotes({ ...rawNotes, thermometer: { level: "calm", reason: "", signals: [{ kind: "good", text: "Pedro gostou." }] } }, partnerTemplate, "fake-model");
    const text = notesToPlainText("Conversa", parsed);
    expect(text).toContain("## Termômetro: Tranquila\n\n### Sinais bons\n- Pedro gostou.");
    expect(text).not.toContain("Reclamações");
  });

  it("troca o nome de quem falou também no termômetro", () => {
    const parsed = parseGeneratedNotes(rawNotes, partnerTemplate, "fake-model");
    const renamed = renameInNotes(parsed, "Pedro", "Pedro Alves");
    expect(renamed.thermometer?.signals.every((signal) => signal.text.startsWith("Pedro Alves "))).toBe(true);
    expect(renamed.thermometer?.level).toBe("risk");
  });
});
