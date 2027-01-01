import { groupWords, type ScribeWord } from "./scribe-words";
import { enqueueSealedPart } from "./sealed-part-queue";
import {
  audioPartPlain,
  boxPublicKeyOf,
  checkOwnerKey,
  loadSodium,
  MAX_AUDIO_SLICE_BYTES,
  MAX_WEB_PART_BYTES,
  partTitle,
  sealWebPart,
  transcriptPartPlain,
  WEB_PART_OVERHEAD,
  type AudioPartHeader,
  type OwnerKey,
  type PinnedKey,
  type SodiumApi,
  type MeetingStartWrap,
  type TranscriptLine,
  type WebPartSource,
} from "./web-seal";

export type SealedOwner = { sodium: SodiumApi; key: OwnerKey; boxPublicKey: Uint8Array };

export type RecordingStart = { sources: string[]; onEndFolderId: string | null; title?: string; calendarEventId?: string };

export function recordingStartBody(start: RecordingStart, wraps?: MeetingStartWrap[]): Record<string, unknown> {
  const { title, ...shared } = start;
  return wraps ? { ...shared, e2e: { fields: {}, wraps } } : { ...shared, title };
}

export type OwnerKeyOutcome =
  | { kind: "sealed"; owner: SealedOwner }
  | { kind: "plain" }
  | { kind: "changed"; owner: SealedOwner; pin: PinnedKey }
  | { kind: "refused"; message: string };

export type SealedTake = { source: WebPartSource; take: number; startedAt: number; mime: string; blobs: Blob[] };

export type LevelMeterLike = { reset: () => void; close: () => void } | null;

export type SealedTakeLoop = { metered: boolean; take: SealedTake; pause: () => void; resume: () => void; stop: () => Promise<void> };

export type SealedSession = {
  meetingId: string;
  owner: SealedOwner;
  takes: SealedTake[];
  audioSeq: Record<WebPartSource, number>;
  transcriptSeq: Record<WebPartSource, number>;
  nextTake: Record<WebPartSource, number>;
  title?: string;
};

const PIN_PREFIX = "zumzum:e2e:pin:";
const SLICE_MILLISECONDS = 30_000;
const FIRST_SLICE_MILLISECONDS = 3_000;
const AUDIO_BITS_PER_SECOND = 32_000;
const KEY_REFUSED = "Não consegui confirmar a chave da sua conta. Recarregue a página e tente de novo.";
export const NO_KEY_MESSAGE = "Abra o ZumZum no computador para criar a sua chave.";

function pinKey(email: string): string {
  return `${PIN_PREFIX}${email.trim().toLowerCase()}`;
}

export function readPin(email: string): PinnedKey | null {
  try {
    const stored = JSON.parse(localStorage.getItem(pinKey(email)) ?? "null") as PinnedKey | null;
    return stored && typeof stored.publicIdentity === "string" && typeof stored.version === "number" ? stored : null;
  } catch {
    return null;
  }
}

export function writePin(email: string, pin: PinnedKey): void {
  try {
    localStorage.setItem(pinKey(email), JSON.stringify(pin));
  } catch {}
}

export async function prepareSealedOwner(fetcher: typeof fetch = fetch): Promise<OwnerKeyOutcome> {
  let response: Response;
  try {
    response = await fetcher("/api/e2e/me/public-key", { credentials: "same-origin", cache: "no-store" });
  } catch {
    return { kind: "refused", message: "Sem conexão com o ZumZum. Confira a internet e tente de novo." };
  }
  try {
    if (response.status === 404) return await missingKeyOutcome(response);
    if (!response.ok) return { kind: "refused", message: KEY_REFUSED };
    const key = (await response.json()) as OwnerKey;
    const sodium = await loadSodium();
    const check = checkOwnerKey(sodium, key, readPin(key.email));
    if (check.status === "invalid") return { kind: "refused", message: KEY_REFUSED };
    const owner = { sodium, key, boxPublicKey: boxPublicKeyOf(sodium, key) };
    if (check.status === "changed") return { kind: "changed", owner, pin: check.pin };
    writePin(key.email, check.pin);
    return { kind: "sealed", owner };
  } catch {
    return { kind: "refused", message: KEY_REFUSED };
  }
}

const RELOAD_TO_RECORD = "A criptografia da sua conta mudou. Recarregue a página e tente de novo.";

async function missingKeyOutcome(response: Response): Promise<OwnerKeyOutcome> {
  const body = (await response.json().catch(() => null)) as { error?: unknown; message?: unknown } | null;
  if (body?.error !== "no-key") return { kind: "refused", message: RELOAD_TO_RECORD };
  return { kind: "refused", message: typeof body.message === "string" && body.message ? body.message : NO_KEY_MESSAGE };
}

export function newSealedSession(meetingId: string, owner: SealedOwner, title?: string): SealedSession {
  const kept = partTitle(title);
  return { meetingId, owner, takes: [], audioSeq: { mic: 0, tab: 0 }, transcriptSeq: { mic: 0, tab: 0 }, nextTake: { mic: 0, tab: 0 }, ...(kept ? { title: kept } : {}) };
}

async function queuePart(session: SealedSession, part: { kind: "audio" | "transcript"; source: WebPartSource; seq: number; plain: Uint8Array }): Promise<void> {
  const sealed = sealWebPart(session.owner.sodium, { meetingId: session.meetingId, ...part, boxPublicKey: session.owner.boxPublicKey });
  await enqueueSealedPart({ meetingId: session.meetingId, kind: part.kind, source: part.source, seq: part.seq, keyVersion: session.owner.key.version, sealed: new Blob([sealed]) });
}

type AudioSlot = { seq: number; part: number };

function slotsFor(session: SealedSession, source: WebPartSource, bytes: number, firstPart: number): AudioSlot[] {
  const pieces = Math.max(1, Math.ceil(bytes / MAX_AUDIO_SLICE_BYTES));
  return Array.from({ length: pieces }, (_, index) => ({ seq: session.audioSeq[source]++, part: firstPart + index }));
}

async function queueAudio(session: SealedSession, source: WebPartSource, header: Omit<AudioPartHeader, "v" | "part" | "title">, slots: AudioSlot[], audio: Blob): Promise<void> {
  for (const [index, slot] of slots.entries()) {
    const piece = new Uint8Array(await audio.slice(index * MAX_AUDIO_SLICE_BYTES, (index + 1) * MAX_AUDIO_SLICE_BYTES).arrayBuffer());
    const plain = audioPartPlain({ v: 1, ...header, part: slot.part, ...(slot.part === 0 && session.title ? { title: session.title } : {}) }, piece);
    await queuePart(session, { kind: "audio", source, seq: slot.seq, plain });
  }
}

export async function sealAudioFile(session: SealedSession, file: { audio: Blob; mime: string; startedAt: number }): Promise<void> {
  const source: WebPartSource = "mic";
  const header = { take: session.nextTake[source]++, startedAt: file.startedAt, offsetMs: 0, mime: file.mime };
  await queueAudio(session, source, header, slotsFor(session, source, file.audio.size, 0), file.audio);
}

export function startSealedTake(input: {
  session: SealedSession;
  source: WebPartSource;
  stream: MediaStream;
  mimeType: string | undefined;
  meter: LevelMeterLike;
  onQueued: () => void;
}): SealedTakeLoop {
  const { session, source } = input;
  const recorder = new MediaRecorder(new MediaStream(input.stream.getAudioTracks()), { ...(input.mimeType ? { mimeType: input.mimeType } : {}), audioBitsPerSecond: AUDIO_BITS_PER_SECOND });
  const take: SealedTake = { source, take: session.nextTake[source]++, startedAt: Date.now(), mime: input.mimeType ?? "audio/webm", blobs: [] };
  session.takes.push(take);
  const pending: Promise<void>[] = [];
  let part = 0;
  let sliceStartedAt = take.startedAt;

  recorder.ondataavailable = (event) => {
    if (event.data.size === 0) return;
    take.mime = recorder.mimeType || take.mime;
    take.blobs.push(event.data);
    const offsetMs = sliceStartedAt - take.startedAt;
    sliceStartedAt = Date.now();
    const slots = slotsFor(session, source, event.data.size, part);
    part += slots.length;
    const work = queueAudio(session, source, { take: take.take, startedAt: take.startedAt, offsetMs, mime: take.mime }, slots, event.data)
      .then(input.onQueued)
      .catch((error) => console.error("[zumzum] could not seal an audio part", error));
    pending.push(work);
  };

  recorder.start(SLICE_MILLISECONDS);
  const early = setTimeout(() => {
    if (recorder.state === "recording") recorder.requestData();
  }, FIRST_SLICE_MILLISECONDS);

  return {
    metered: input.meter !== null,
    take,
    pause: () => {
      if (recorder.state === "recording") recorder.pause();
    },
    resume: () => {
      if (recorder.state === "paused") recorder.resume();
    },
    stop: async () => {
      clearTimeout(early);
      if (recorder.state !== "inactive") {
        await new Promise<void>((resolve) => {
          recorder.addEventListener("stop", () => resolve(), { once: true });
          recorder.stop();
        });
      }
      input.meter?.close();
      await Promise.all(pending);
    },
  };
}

function extensionFor(mime: string): string {
  if (mime.includes("ogg")) return "ogg";
  if (mime.includes("mp4")) return "m4a";
  return "webm";
}

type TranscriptionGrant = { url: string; token: string; model: string; language: string; keyterms?: string[] };

async function transcribeTake(take: SealedTake, fetcher: typeof fetch): Promise<TranscriptLine[] | "unavailable" | null> {
  const granted = await fetcher("/api/transcription/token", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ mode: "batch", retention: "zero" }),
    credentials: "same-origin",
  });
  if (granted.status === 404 || granted.status === 409 || granted.status === 503) return "unavailable";
  if (!granted.ok) return null;
  const grant = (await granted.json()) as TranscriptionGrant;
  const mime = take.mime.split(";")[0]?.trim() || "audio/webm";
  const form = new FormData();
  form.set("model_id", grant.model);
  form.set("language_code", grant.language);
  form.set("tag_audio_events", "false");
  form.set("diarize", "true");
  form.set("timestamps_granularity", "word");
  for (const keyterm of grant.keyterms ?? []) form.append("keyterms", keyterm);
  form.set("file", new Blob(take.blobs, { type: mime }), `audio.${extensionFor(mime)}`);
  const endpoint = new URL(grant.url);
  endpoint.searchParams.set("token", grant.token);
  const answer = await fetcher(endpoint.toString(), { method: "POST", body: form });
  if (!answer.ok) return null;
  const payload = (await answer.json()) as { words?: unknown };
  return groupWords(Array.isArray(payload.words) ? (payload.words as ScribeWord[]) : []);
}

export function splitTranscript(take: number, lines: TranscriptLine[]): TranscriptLine[][] {
  const fits = (chunk: TranscriptLine[]) => transcriptPartPlain(take, chunk).byteLength + WEB_PART_OVERHEAD <= MAX_WEB_PART_BYTES;
  if (fits(lines)) return [lines];
  if (lines.length <= 1) return [lines.map((line) => ({ ...line, text: line.text.slice(0, 100_000) }))];
  const middle = Math.ceil(lines.length / 2);
  return [...splitTranscript(take, lines.slice(0, middle)), ...splitTranscript(take, lines.slice(middle))];
}

export async function transcribeSealedSession(session: SealedSession, onQueued: () => void, fetcher: typeof fetch = fetch): Promise<void> {
  for (const take of session.takes) {
    if (take.blobs.length === 0) continue;
    const lines = await transcribeTake(take, fetcher).catch((error) => {
      console.error("[zumzum] could not transcribe a sealed take", error);
      return null;
    });
    if (lines === "unavailable") return;
    if (!lines || lines.length === 0) continue;
    for (const chunk of splitTranscript(take.take, lines)) {
      await queuePart(session, { kind: "transcript", source: take.source, seq: session.transcriptSeq[take.source]++, plain: transcriptPartPlain(take.take, chunk) });
    }
    take.blobs = [];
    onQueued();
  }
}
