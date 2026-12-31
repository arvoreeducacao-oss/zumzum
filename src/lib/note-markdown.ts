import type { NoteRecord } from "./meetings";
import { stripPrintRefs } from "./notes/schema";
import { thermometerMarkdownLines } from "./notes/thermometer";

export function buildNoteMarkdown(title: string, note: Pick<NoteRecord, "generated" | "myNotes">, includeMyNotes: boolean): string {
  const blocks: string[] = [`# ${title.trim() || "Sem título"}`];
  const summary = note.generated?.summary?.trim();
  if (summary) blocks.push(summary);
  if (note.generated?.thermometer) blocks.push(thermometerMarkdownLines(note.generated.thermometer).join("\n"));
  for (const section of note.generated?.sections ?? []) {
    if (section.items.length === 0) continue;
    blocks.push([`## ${section.title}`, ...section.items.map((item) => `- ${stripPrintRefs(item.text)}`)].join("\n"));
  }
  if (includeMyNotes && note.myNotes.trim()) blocks.push(`## Minhas notas\n\n${note.myNotes}`);
  return blocks.join("\n\n");
}
