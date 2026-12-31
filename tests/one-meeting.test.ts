import { describe, expect, it } from "vitest";
import { gapOrder, gapWindows, renumberAnonymous, sameDomain } from "@/lib/one-meeting";

const MINUTE = 60_000;
const span = (from: number, to: number) => ({ from: from * MINUTE, to: to * MINUTE });

describe("gap windows of the recordings of one call", () => {
  it("gives the sibling only the part the chosen recording did not cover", () => {
    expect(gapWindows(span(0, 35), [{ id: "b", span: span(25, 60) }])).toEqual(new Map([["b", [span(35, 60)]]]));
  });

  it("asks nothing from siblings that only add a few seconds", () => {
    expect(gapWindows(span(0, 60), [{ id: "b", span: span(-0.5, 60.5) }, { id: "c", span: span(1, 59) }]).size).toBe(0);
  });

  it("never gives the same stretch to two siblings", () => {
    const windows = gapWindows(span(25, 60), [
      { id: "a", span: span(0, 35) },
      { id: "c", span: span(0, 30) },
    ]);
    expect(windows).toEqual(new Map([["a", [span(0, 25)]]]));
  });

  it("splits a sibling that covers both ends", () => {
    expect(gapWindows(span(10, 50), [{ id: "b", span: span(0, 60) }])).toEqual(new Map([["b", [span(0, 10), span(50, 60)]]]));
  });

  it("orders siblings by the longest recording, then the earliest start", () => {
    const at = (minute: number) => new Date(minute * MINUTE);
    expect(gapOrder([{ id: "x", seconds: 60, started_at: at(5) }, { id: "y", seconds: 120, started_at: at(9) }, { id: "z", seconds: 60, started_at: at(1) }]).map((one) => one.id)).toEqual(["y", "z", "x"]);
  });
});

describe("the people of one call", () => {
  it("only matches the same e-mail domain", () => {
    expect(sameDomain("Lia.Moreira@Exemplo.com", " caio@exemplo.com ")).toBe(true);
    expect(sameDomain("lia@exemplo.com", "ana@outro.com")).toBe(false);
    expect(sameDomain("lia@exemplo.com", "sem-arroba")).toBe(false);
  });

  it("moves anonymous voices past the ones the meeting already has", () => {
    expect(renumberAnonymous("Pessoa 1", 2)).toBe("Pessoa 3");
    expect(renumberAnonymous("Lia Moreira", 2)).toBe("Lia Moreira");
    expect(renumberAnonymous("Pessoa 98", 5)).toBe("Pessoa 103");
  });
});
