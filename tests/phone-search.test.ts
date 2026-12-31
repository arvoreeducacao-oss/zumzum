import { describe, expect, it } from "vitest";
import type { PhoneRow } from "@/lib/phone-row";
import { computerSearchHref, findInSealed, type FoundHit, gatherFound, inScope, phoneSearchHref, type SearchAnswer, searchScopeFrom } from "@/lib/phone-search";
import type { SealedPreview } from "@/lib/sealed-open";

function row(id: string, change: Partial<PhoneRow> = {}): PhoneRow {
  return {
    id,
    title: `Reunião ${id}`,
    sealed: false,
    day: { key: "2026-12-30", label: "Hoje" },
    time: "10:00",
    shortDay: "Hoje",
    duration: "30 min",
    people: [],
    status: null,
    summary: "",
    openTasks: 0,
    doneTaskIds: [],
    isOwner: true,
    isMine: true,
    canShare: true,
    audience: { kind: "private", label: "Só você" },
    ...change,
  };
}

const preview = {
  title: "Visita ao espaço",
  participants: [],
  summary: { summary: "A gráfica pede dez dias úteis.", sections: [{ title: "Decisões", items: [{ text: "A sala de oficina fica no térreo." }] }] },
  tasks: [{ id: "t1", text: "Mandar a planta para Olívia", owner: "", done: false, mine: true }],
} as unknown as SealedPreview;

describe("phone search addresses", () => {
  it("carries the query and the list between the computer and the phone", () => {
    expect(phoneSearchHref("feira", "")).toBe("/search?q=feira");
    expect(phoneSearchHref("", "minhas")).toBe("/search?v=mine");
    expect(phoneSearchHref("", "compartilhadas")).toBe("/search?v=shared");
    expect(computerSearchHref("", "shared")).toBe("/?v=compartilhadas");
    expect(computerSearchHref("a&b", "all")).toBe("/?q=a%26b");
    expect(computerSearchHref("", "all")).toBe("/");
  });

  it("falls back to every meeting on an unknown list", () => {
    expect(searchScopeFrom("other")).toBe("all");
    expect(searchScopeFrom(null)).toBe("all");
    expect(phoneSearchHref("", "outra")).toBe("/search");
  });
});

describe("inScope", () => {
  it("splits the meetings between mine and shared, never in both", () => {
    for (const isMine of [true, false]) {
      expect(inScope({ isMine }, "all")).toBe(true);
      expect(inScope({ isMine }, "mine")).not.toBe(inScope({ isMine }, "shared"));
    }
  });
});

describe("findInSealed", () => {
  it("reads the title first and shows no excerpt for it", () => {
    expect(findInSealed("Reunião das 10:00", preview, "VISITA")).toEqual({ match: "title", snippet: "", speaker: "" });
  });

  it("reads the notes, the summary and the tasks", () => {
    expect(findInSealed("", preview, "térreo")?.snippet).toBe("A sala de oficina fica no térreo.");
    expect(findInSealed("", preview, "gráfica")?.snippet).toBe("A gráfica pede dez dias úteis.");
    expect(findInSealed("", preview, "planta")?.match).toBe("notes");
    expect(findInSealed("", preview, "credenciamento")).toBeNull();
  });

  it("falls back to the title on the screen while the meeting is locked", () => {
    expect(findInSealed("Reunião das 10:00", null, "das 10")?.match).toBe("title");
    expect(findInSealed("Reunião das 10:00", null, "gráfica")).toBeNull();
  });
});

describe("gatherFound", () => {
  const answer = (results: SearchAnswer["groups"][number]["results"]): SearchAnswer => ({ groups: [{ match: "transcript", results }] });

  it("puts what the server found and what the phone opened in one list, newest first", () => {
    const rows = [row("a"), row("b", { sealed: true }), row("c")];
    const sealed = new Map<string, FoundHit>([["b", { match: "transcript", snippet: "", speaker: "" }]]);
    const found = gatherFound(rows, answer([{ id: "c", snippet: "a gráfica", speaker: "Caetano", row: rows[2] }, { id: "a", snippet: "gráfica", speaker: "", row: rows[0] }]), sealed, "gráfica");
    expect(found.groups.map((group) => [group.key, group.rows.map((item) => item.id)])).toEqual([["transcript", ["a", "b", "c"]]]);
    expect(found.hits.get("c")).toEqual({ query: "gráfica", snippet: "a gráfica", speaker: "Caetano" });
    expect(found.total).toBe(3);
  });

  it("keeps a meeting older than the ones the phone loaded", () => {
    const old = row("old", { shortDay: "3 de mar" });
    const found = gatherFound([row("a")], answer([{ id: "old", snippet: "gráfica", speaker: "", row: old }]), new Map(), "gráfica");
    expect(found.groups[0]?.rows).toEqual([old]);
  });

  it("ignores the server on a sealed meeting, which only the phone can read", () => {
    const sealed = row("s", { sealed: true });
    expect(gatherFound([sealed], answer([{ id: "s", snippet: "", speaker: "", row: sealed }]), new Map(), "reunião").total).toBe(0);
  });

  it("orders the groups by title, notes and transcript", () => {
    const rows = [row("a"), row("b"), row("c")];
    const sealed = new Map<string, FoundHit>([
      ["a", { match: "transcript", snippet: "x", speaker: "" }],
      ["b", { match: "title", snippet: "", speaker: "" }],
      ["c", { match: "notes", snippet: "x", speaker: "" }],
    ]);
    expect(gatherFound(rows, null, sealed, "x").groups.map((group) => group.key)).toEqual(["title", "notes", "transcript"]);
  });
});
