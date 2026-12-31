import { describe, expect, it } from "vitest";
import { cleanSuggestedTitle, isGenericMeetingTitle } from "@/lib/meeting-title";
import { suggestedTitleOf } from "@/lib/notes/schema";

describe("título automático da reunião", () => {
  it("reconhece os nomes que o ZumZum dá quando a reunião não tem nome", () => {
    for (const title of ["", "  ", "Reunião", "Reunião no computador", "Reunião no Meet", "Reunião no Zoom", "Reunião no Google Meet", "Nova gravação", "Sem título"]) {
      expect(isGenericMeetingTitle(title)).toBe(true);
    }
    for (const title of ["Daily", "Retro do ciclo", "Reunião de pais", "Reunião no MEC", "Piloto de leitura"]) {
      expect(isGenericMeetingTitle(title)).toBe(false);
    }
  });

  it("limpa a sugestão do modelo e recusa a que não serve", () => {
    expect(cleanSuggestedTitle("  \"Piloto de leitura na rede.\" ")).toBe("Piloto de leitura na rede");
    expect(cleanSuggestedTitle("Reunião no Zoom")).toBeNull();
    expect(cleanSuggestedTitle("")).toBeNull();
    expect(cleanSuggestedTitle(42)).toBeNull();
    expect(cleanSuggestedTitle("x".repeat(81))).toBeNull();
  });

  it("lê o título da resposta do modelo em objeto ou em texto", () => {
    expect(suggestedTitleOf({ title: "Repasse da distribuidora", summary: "s" })).toBe("Repasse da distribuidora");
    expect(suggestedTitleOf('```json\n{"title":"Plano do piloto","summary":"s"}\n```')).toBe("Plano do piloto");
    expect(suggestedTitleOf({ summary: "s" })).toBeNull();
    expect(suggestedTitleOf("sem json")).toBeNull();
  });
});
