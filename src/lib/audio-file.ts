const PLAYER_PATIENCE_MS = 5_000;
const HEAD_BYTES = 512;
const OGG_LARGEST_PAGE_BYTES = 27 + 255 + 255 * 255;
const OGG_POSITION_OFFSET = 6;
const OGG_POSITION_BYTES = 8;
const OPUS_SAMPLES_PER_MS = 48n;
const LONGEST_MS = 24 * 60 * 60 * 1000;

async function bytesOf(blob: Blob): Promise<Uint8Array<ArrayBuffer>> {
  return new Uint8Array(await blob.arrayBuffer());
}

function hasText(bytes: Uint8Array, text: string, at: number): boolean {
  return [...text].every((letter, index) => bytes[at + index] === letter.charCodeAt(0));
}

export function soundOf(head: Uint8Array): string | null {
  const [first = 0, second = 0, third = 0, fourth = 0] = head;
  if (hasText(head, "OggS", 0)) return "audio/ogg";
  if (hasText(head, "ftyp", 4)) return "audio/mp4";
  if (hasText(head, "RIFF", 0) && hasText(head, "WAVE", 8)) return "audio/wav";
  if (hasText(head, "fLaC", 0)) return "audio/flac";
  if (hasText(head, "ID3", 0)) return "audio/mpeg";
  if (first === 0x1a && second === 0x45 && third === 0xdf && fourth === 0xa3) return "audio/webm";
  if (first === 0xff && (second & 0xf6) === 0xf0) return "audio/aac";
  if (first === 0xff && (second & 0xe0) === 0xe0) return "audio/mpeg";
  return null;
}

export async function audioTypeOf(file: Blob): Promise<string | null> {
  return soundOf(await bytesOf(file.slice(0, HEAD_BYTES)));
}

export async function opusDurationMs(file: Blob): Promise<number | null> {
  const head = await bytesOf(file.slice(0, HEAD_BYTES));
  if (!head.some((_, index) => hasText(head, "OpusHead", index))) return null;
  const tail = await bytesOf(file.slice(Math.max(0, file.size - OGG_LARGEST_PAGE_BYTES)));
  const lastPage = tail.findLastIndex((_, index) => index + OGG_POSITION_OFFSET + OGG_POSITION_BYTES <= tail.byteLength && hasText(tail, "OggS", index));
  if (lastPage < 0) return null;
  const samples = new DataView(tail.buffer).getBigInt64(lastPage + OGG_POSITION_OFFSET, true);
  const durationMs = Number(samples / OPUS_SAMPLES_PER_MS);
  return durationMs > 0 && durationMs <= LONGEST_MS ? durationMs : null;
}

function playerDurationMs(file: Blob): Promise<number | null> {
  return new Promise((resolve) => {
    const player = new Audio();
    const address = URL.createObjectURL(file);
    const answer = (durationMs: number | null) => {
      clearTimeout(patience);
      player.onloadedmetadata = null;
      player.onerror = null;
      player.removeAttribute("src");
      URL.revokeObjectURL(address);
      resolve(durationMs);
    };
    const patience = setTimeout(() => answer(null), PLAYER_PATIENCE_MS);
    player.onloadedmetadata = () => answer(Number.isFinite(player.duration) ? Math.round(player.duration * 1000) : null);
    player.onerror = () => answer(null);
    player.preload = "metadata";
    player.src = address;
  });
}

export async function audioDurationMs(file: Blob): Promise<number> {
  return (await opusDurationMs(file)) ?? (await playerDurationMs(file)) ?? 0;
}
