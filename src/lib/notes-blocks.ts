export type NotesBlock =
  | { kind: "paragraph"; text: string }
  | { kind: "gap" }
  | { kind: "bullets"; items: string[] }
  | { kind: "numbers"; start: number; items: string[] };

const BULLET = /^\s*[-*]\s+(.*)$/;
const NUMBER = /^\s*(\d{1,3})\.\s+(.*)$/;
const HEADING = /^\s*#{1,6}\s+(.*?)\s*#*\s*$/;

function paragraphText(line: string): string {
  const heading = HEADING.exec(line)?.[1];
  return heading ? `**${heading}**` : line.trim();
}

export function notesBlocks(text: string): NotesBlock[] {
  const blocks: NotesBlock[] = [];
  let gapPending = false;
  for (const line of text.split("\n")) {
    if (line.trim() === "") {
      gapPending = blocks.length > 0;
      continue;
    }
    if (gapPending) {
      blocks.push({ kind: "gap" });
      gapPending = false;
    }
    const last = blocks.at(-1);
    const bullet = BULLET.exec(line);
    if (bullet) {
      const item = bullet[1] ?? "";
      if (last?.kind === "bullets") last.items.push(item);
      else blocks.push({ kind: "bullets", items: [item] });
      continue;
    }
    const number = NUMBER.exec(line);
    if (number) {
      const item = number[2] ?? "";
      if (last?.kind === "numbers") last.items.push(item);
      else blocks.push({ kind: "numbers", start: Number(number[1]), items: [item] });
      continue;
    }
    blocks.push({ kind: "paragraph", text: paragraphText(line) });
  }
  return blocks;
}
