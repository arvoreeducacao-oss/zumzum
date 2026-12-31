import { describe, expect, it } from "vitest";
import { teamTabFromParam, teamTabHref } from "@/lib/team-tabs";

const TEAM_ID = "0b6f1c1e-2f1d-4a59-9a3e-6a2f4e0f5b11";

describe("team tabs in the address", () => {
  it("opens the meetings tab without the parameter", () => {
    expect(teamTabFromParam(undefined)).toBe("meetings");
  });

  it("reads the glossary and people tabs", () => {
    expect(teamTabFromParam("glossario")).toBe("glossary");
    expect(teamTabFromParam("pessoas")).toBe("people");
  });

  it("falls back to meetings for an empty or unknown value", () => {
    expect(teamTabFromParam("")).toBe("meetings");
    expect(teamTabFromParam("reunioes")).toBe("meetings");
    expect(teamTabFromParam("people")).toBe("meetings");
  });

  it("takes the first value when the parameter repeats", () => {
    expect(teamTabFromParam(["pessoas", "glossario"])).toBe("people");
  });

  it("builds the address of each tab, with meetings at the bare team address", () => {
    expect(teamTabHref(TEAM_ID, "meetings")).toBe(`/times/${TEAM_ID}`);
    expect(teamTabHref(TEAM_ID, "glossary")).toBe(`/times/${TEAM_ID}?aba=glossario`);
    expect(teamTabHref(TEAM_ID, "people")).toBe(`/times/${TEAM_ID}?aba=pessoas`);
  });

  it("reads back the tab of every address it builds", () => {
    for (const tab of ["meetings", "glossary", "people"] as const) {
      const aba = new URL(teamTabHref(TEAM_ID, tab), "http://aveia.test").searchParams.get("aba") ?? undefined;
      expect(teamTabFromParam(aba)).toBe(tab);
    }
  });
});
