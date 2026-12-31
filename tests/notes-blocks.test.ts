import { describe, expect, it } from "vitest";
import { notesBlocks } from "@/lib/notes-blocks";

describe("notesBlocks", () => {
  it("keeps each line, groups list items and turns a blank line into a gap", () => {
    const note = "Pra virar pras **lideranças**\n- Garantir fluência\n* Deixar um projeto\n\n\nPróximos passos\n1. Mandar o material\n2. Marcar a revisão\n";
    expect(notesBlocks(note)).toEqual([
      { kind: "paragraph", text: "Pra virar pras **lideranças**" },
      { kind: "bullets", items: ["Garantir fluência", "Deixar um projeto"] },
      { kind: "gap" },
      { kind: "paragraph", text: "Próximos passos" },
      { kind: "numbers", start: 1, items: ["Mandar o material", "Marcar a revisão"] },
    ]);
  });

  it("starts a numbered list where the note starts it and turns headings into bold lines", () => {
    expect(notesBlocks("\n## Decisões\n3. terceira\n- 4. not a number")).toEqual([
      { kind: "paragraph", text: "**Decisões**" },
      { kind: "numbers", start: 3, items: ["terceira"] },
      { kind: "bullets", items: ["4. not a number"] },
    ]);
  });

  it("leaves plain text alone", () => {
    expect(notesBlocks("só uma linha")).toEqual([{ kind: "paragraph", text: "só uma linha" }]);
    expect(notesBlocks("")).toEqual([]);
  });
});
