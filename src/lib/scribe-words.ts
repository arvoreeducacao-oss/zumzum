const UTTERANCE_GAP_SECONDS = 1.5;
const UTTERANCE_SOFT_CHARS = 500;

export type ScribeWord = { text: string; type?: string; start?: number | null; end?: number | null; speaker_id?: string | null };

export type Utterance = { speaker: number; text: string; startMs: number; endMs: number };

export function groupWords(words: ScribeWord[]): Utterance[] {
  const speakers: string[] = [];
  const utterances: Utterance[] = [];
  let open: { speaker: number; text: string; start: number; end: number } | null = null;
  const close = () => {
    if (!open) return;
    const text = open.text.replace(/\s+/g, " ").trim();
    if (/[\p{L}\p{N}]/u.test(text)) utterances.push({ speaker: open.speaker, text, startMs: Math.round(open.start * 1000), endMs: Math.round(open.end * 1000) });
    open = null;
  };
  for (const word of words) {
    if (word.type === "audio_event" || typeof word.text !== "string") continue;
    if (word.type === "spacing") {
      if (open) open.text += word.text;
      continue;
    }
    const id = word.speaker_id ?? "";
    let speaker = speakers.indexOf(id) + 1;
    if (speaker === 0) speaker = speakers.push(id);
    const start = typeof word.start === "number" ? word.start : 0;
    const end = typeof word.end === "number" ? word.end : start;
    if (open) {
      const sentenceEnded = /[.?!]\s*$/.test(open.text);
      if (open.speaker !== speaker || start - open.end > UTTERANCE_GAP_SECONDS || (open.text.length > UTTERANCE_SOFT_CHARS && sentenceEnded)) close();
    }
    if (open) {
      open.text += word.text;
      open.end = end;
    } else {
      open = { speaker, text: word.text, start, end };
    }
  }
  close();
  return utterances;
}
