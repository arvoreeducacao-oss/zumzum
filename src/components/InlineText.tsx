export function splitBold(text: string): { text: string; bold: boolean }[] {
  const pieces: { text: string; bold: boolean }[] = [];
  const pattern = /\*\*([^*]+)\*\*/g;
  let cursor = 0;
  let match = pattern.exec(text);
  while (match) {
    if (match.index > cursor) pieces.push({ text: text.slice(cursor, match.index), bold: false });
    pieces.push({ text: match[1] ?? "", bold: true });
    cursor = match.index + match[0].length;
    match = pattern.exec(text);
  }
  if (cursor < text.length) pieces.push({ text: text.slice(cursor), bold: false });
  return pieces;
}

export function InlineText({ text }: { text: string }) {
  return (
    <>
      {splitBold(text).map((piece, index) => (piece.bold ? <b key={index}>{piece.text}</b> : <span key={index}>{piece.text}</span>))}
    </>
  );
}
