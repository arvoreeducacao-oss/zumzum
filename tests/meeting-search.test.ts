import { describe, expect, it } from "vitest";
import { excerptAround, normalizeSearchQuery } from "@/lib/meeting-search";

describe("excerptAround", () => {
  it("keeps a short text whole", () => {
    expect(excerptAround("Meta de leitura com piloto em 5 escolas.", "piloto")).toBe("Meta de leitura com piloto em 5 escolas.");
  });

  it("starts at a word near a match deep in the text", () => {
    const text = `${"palavra ".repeat(30)}o piloto atrasou porque a lista chegou tarde.`;
    const excerpt = excerptAround(text, "piloto");
    expect(excerpt.startsWith("…palavra ")).toBe(true);
    expect(excerpt).toContain("o piloto atrasou");
    expect(excerpt.indexOf("piloto")).toBeLessThanOrEqual(45);
  });

  it("cuts a long text and marks the cut", () => {
    const excerpt = excerptAround(`piloto ${"x".repeat(400)}`, "piloto");
    expect(excerpt.endsWith("…")).toBe(true);
    expect(excerpt.length).toBeLessThanOrEqual(181);
  });

  it("drops list and heading marks from notes", () => {
    expect(excerptAround("## Decisões\n- seguir com o **piloto**\n- revisar", "piloto")).toBe("Decisões seguir com o piloto revisar");
  });

  it("finds the match without caring about case", () => {
    expect(excerptAround(`${"a ".repeat(40)}PILOTO no fim`, "piloto")).toContain("PILOTO no fim");
  });
});

describe("normalizeSearchQuery", () => {
  it("trims and caps the query at 200 characters", () => {
    expect(normalizeSearchQuery("  piloto  ")).toBe("piloto");
    expect(normalizeSearchQuery("a".repeat(300))).toHaveLength(200);
  });
});
