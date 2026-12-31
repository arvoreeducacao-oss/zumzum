import { describe, expect, it } from "vitest";
import { placeScreenshots, screenshotPlace } from "@/lib/screenshot-placement";
import { splitPrintRefs, stripPrintRefs } from "@/lib/notes/schema";
import { screenshotMimeOf, spreadPick } from "@/lib/screenshots";

const line = (at: string) => ({ at });

describe("lugar da print na transcrição", () => {
  it("fica depois da última fala que veio antes dela", () => {
    const lines = [line("2026-11-03T12:00:00Z"), line("2026-11-03T12:01:00Z"), line("2026-11-03T12:02:00Z")];
    const placed = placeScreenshots(lines, [
      { id: "1", at: "2026-11-03T11:59:00Z", app: "", window: "" },
      { id: "2", at: "2026-11-03T12:01:30Z", app: "", window: "" },
      { id: "3", at: "2026-11-03T12:01:40Z", app: "", window: "" },
      { id: "4", at: "2026-11-03T12:05:00Z", app: "", window: "" },
    ]);
    expect(placed.get(-1)?.map((shot) => shot.id)).toEqual(["1"]);
    expect(placed.get(1)?.map((shot) => shot.id)).toEqual(["2", "3"]);
    expect(placed.get(2)?.map((shot) => shot.id)).toEqual(["4"]);
    expect(placed.has(0)).toBe(false);
  });

  it("sem fala nenhuma, todas ficam no começo", () => {
    expect(placeScreenshots([], [{ id: "1", at: "2026-11-03T12:00:00Z", app: "", window: "" }]).get(-1)).toHaveLength(1);
  });
});

describe("tipo da print", () => {
  it("reconhece JPEG e PNG pelos primeiros bytes e recusa o resto", () => {
    expect(screenshotMimeOf(new Uint8Array([0xff, 0xd8, 0xff, 0xdb]))).toBe("image/jpeg");
    expect(screenshotMimeOf(new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))).toBe("image/png");
    expect(screenshotMimeOf(new TextEncoder().encode("<svg onload=alert(1)>"))).toBeNull();
    expect(screenshotMimeOf(new Uint8Array())).toBeNull();
  });
});

describe("prints citadas nas notas", () => {
  it("separa o rótulo do texto e some com ele no texto puro", () => {
    expect(splitPrintRefs("O painel mostrou 42 [P2] e caiu [P10]")).toEqual([
      { text: "O painel mostrou 42", print: null },
      { text: "", print: "P2" },
      { text: " e caiu", print: null },
      { text: "", print: "P10" },
    ]);
    expect(stripPrintRefs("O painel mostrou 42 [P2].")).toBe("O painel mostrou 42.");
    expect(splitPrintRefs("sem print [P0] nem [X1]")).toEqual([{ text: "sem print [P0] nem [X1]", print: null }]);
  });

  it("com print demais, escolhe espalhado do começo ao fim", () => {
    expect(spreadPick([1, 2, 3, 4, 5, 6, 7, 8, 9], 3)).toEqual([1, 5, 9]);
    expect(spreadPick([1, 2], 5)).toEqual([1, 2]);
  });
});

describe("onde a print foi tirada", () => {
  it("junta o app e a janela, pulando o que veio vazio", () => {
    expect(screenshotPlace({ app: "Figma", window: "Painel de vendas" })).toBe("Figma · Painel de vendas");
    expect(screenshotPlace({ app: "Figma", window: "" })).toBe("Figma");
    expect(screenshotPlace({ app: "", window: "" })).toBe("");
  });
});
