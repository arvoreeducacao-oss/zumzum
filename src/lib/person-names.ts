const SELF_LABELS = new Set(["voce", "you", "eu", "microfone", "som da aba", "chamada"]);

export function plainWords(value: string): string {
  return value
    .normalize("NFD")
    .replace(/[̀-ͯ]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function tokens(name: string): string[] {
  return plainWords(name).split(" ").filter(Boolean);
}

export function namesMatch(speaker: string, attendee: string): boolean {
  const said = tokens(speaker);
  const invited = tokens(attendee);
  if (said.length === 0 || invited.length === 0 || SELF_LABELS.has(said.join(" "))) return false;
  if (said.join(" ") === invited.join(" ")) return true;
  return said.length >= 2 && invited.length >= 2 && said[0] === invited[0] && said[said.length - 1] === invited[invited.length - 1];
}
