import type * as Sodium from "libsodium-wrappers";

export type SodiumApi = typeof Sodium;

export type WebPartKind = "audio" | "transcript";
export type WebPartSource = "mic" | "tab";

export type OwnerKey = { email: string; version: number; publicIdentity: string; accountSignature: string; endorsement: string | null };

export type PinnedKey = { version: number; publicIdentity: string };

export type KeyCheck =
  | { status: "trusted"; pin: PinnedKey }
  | { status: "first"; pin: PinnedKey }
  | { status: "rotated"; pin: PinnedKey }
  | { status: "changed"; pin: PinnedKey }
  | { status: "invalid" };

export type AudioPartHeader = { v: 1; take: number; part: number; startedAt: number; offsetMs: number; mime: string; title?: string };

export const MAX_PART_TITLE_CHARS = 200;

export function partTitle(value: string | undefined): string | undefined {
  const cleaned = (value ?? "").replace(/\p{Cc}/gu, " ").replace(/\s+/g, " ").trim().slice(0, MAX_PART_TITLE_CHARS).trim();
  return cleaned || undefined;
}

export type TranscriptLine = { speaker: number; text: string; startMs: number; endMs: number };

export const SEALED_PREFIX = "e2e:v1:";
export const WRAP_BYTES = 80;
export const MAX_WEB_PART_BYTES = 2 * 1024 * 1024;
export const PUBLIC_IDENTITY_BYTES = 64;
const BOX_KEY_BYTES = 32;
const PART_KEY_BYTES = 32;
const NONCE_BYTES = 24;
const TAG_BYTES = 16;
const AAD_LABEL = "zumzum/content/v1";
const SIGNATURE_LABEL = "zumzum/signature/v1";
const HEADER_LENGTH_BYTES = 4;

export const WEB_PART_OVERHEAD = WRAP_BYTES + SEALED_PREFIX.length + NONCE_BYTES + TAG_BYTES;
export const MAX_AUDIO_SLICE_BYTES = MAX_WEB_PART_BYTES - WEB_PART_OVERHEAD - 1024;

const encoder = new TextEncoder();

let loading: Promise<SodiumApi> | null = null;

export function loadSodium(): Promise<SodiumApi> {
  if (!loading) {
    loading = import("libsodium-wrappers").then(async (module) => {
      const sodium = (module as unknown as { default?: SodiumApi }).default ?? (module as unknown as SodiumApi);
      await sodium.ready;
      return sodium;
    });
  }
  return loading;
}

export function concat(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const total = parts.reduce((sum, part) => sum + part.byteLength, 0);
  const merged = new Uint8Array(new ArrayBuffer(total));
  let offset = 0;
  for (const part of parts) {
    merged.set(part, offset);
    offset += part.byteLength;
  }
  return merged;
}

export function uint32(value: number): Uint8Array {
  const bytes = new Uint8Array(4);
  new DataView(bytes.buffer).setUint32(0, value, false);
  return bytes;
}

export function lengthPrefixed(part: Uint8Array): Uint8Array {
  return concat([uint32(part.byteLength), part]);
}

export function contentAad(scope: string, field: string): Uint8Array {
  return concat([encoder.encode(AAD_LABEL), lengthPrefixed(encoder.encode(scope)), lengthPrefixed(encoder.encode(field))]);
}

export function signedMessage(purpose: string, message: Uint8Array): Uint8Array {
  return concat([encoder.encode(SIGNATURE_LABEL), lengthPrefixed(encoder.encode(purpose)), lengthPrefixed(message)]);
}

export function webPartField(kind: WebPartKind, source: WebPartSource, seq: number): string {
  return `web/${kind}/${source}/${seq}`;
}

export function fromBase64Url(sodium: SodiumApi, value: string): Uint8Array {
  return sodium.from_base64(value, sodium.base64_variants.URLSAFE_NO_PADDING);
}

export function toBase64Url(sodium: SodiumApi, bytes: Uint8Array): string {
  return sodium.to_base64(bytes, sodium.base64_variants.URLSAFE_NO_PADDING);
}

function decodeIdentity(sodium: SodiumApi, value: string): Uint8Array | null {
  try {
    const bytes = fromBase64Url(sodium, value);
    return bytes.byteLength === PUBLIC_IDENTITY_BYTES ? bytes : null;
  } catch {
    return null;
  }
}

function verify(sodium: SodiumApi, identity: Uint8Array, purpose: string, message: Uint8Array, signature: string | null): boolean {
  if (!signature) return false;
  try {
    const signatureBytes = fromBase64Url(sodium, signature);
    if (signatureBytes.byteLength !== 64) return false;
    return sodium.crypto_sign_verify_detached(signatureBytes, signedMessage(purpose, message), identity.subarray(BOX_KEY_BYTES));
  } catch {
    return false;
  }
}

export function verifyAccountKey(sodium: SodiumApi, key: OwnerKey): boolean {
  const identity = decodeIdentity(sodium, key.publicIdentity);
  if (!identity) return false;
  return verify(sodium, identity, "account", concat([identity, encoder.encode(key.email.trim().toLowerCase())]), key.accountSignature);
}

export function verifyKeyChange(sodium: SodiumApi, previous: PinnedKey, next: OwnerKey): boolean {
  const previousIdentity = decodeIdentity(sodium, previous.publicIdentity);
  const nextIdentity = decodeIdentity(sodium, next.publicIdentity);
  if (!previousIdentity || !nextIdentity) return false;
  return verify(sodium, previousIdentity, "key-change", concat([nextIdentity, uint32(next.version)]), next.endorsement);
}

export function checkOwnerKey(sodium: SodiumApi, key: OwnerKey, pinned: PinnedKey | null): KeyCheck {
  if (!verifyAccountKey(sodium, key)) return { status: "invalid" };
  const pin = { version: key.version, publicIdentity: key.publicIdentity };
  if (!pinned) return { status: "first", pin };
  if (pinned.publicIdentity === key.publicIdentity) return { status: "trusted", pin };
  if (key.version === pinned.version + 1 && verifyKeyChange(sodium, pinned, key)) return { status: "rotated", pin };
  return { status: "changed", pin };
}

export function boxPublicKeyOf(sodium: SodiumApi, key: OwnerKey): Uint8Array {
  const identity = decodeIdentity(sodium, key.publicIdentity);
  if (!identity) throw new Error("invalid public identity");
  return identity.slice(0, BOX_KEY_BYTES);
}

export function sealWebPart(
  sodium: SodiumApi,
  input: { meetingId: string; kind: WebPartKind; source: WebPartSource; seq: number; plain: Uint8Array; boxPublicKey: Uint8Array },
): Uint8Array<ArrayBuffer> {
  if (input.plain.byteLength + WEB_PART_OVERHEAD > MAX_WEB_PART_BYTES) throw new Error("web part too large");
  const partKey = sodium.randombytes_buf(PART_KEY_BYTES);
  try {
    const wrap = sodium.crypto_box_seal(partKey, input.boxPublicKey);
    const nonce = sodium.randombytes_buf(NONCE_BYTES);
    const body = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(input.plain, contentAad(input.meetingId.toLowerCase(), webPartField(input.kind, input.source, input.seq)), null, nonce, partKey);
    return concat([wrap, encoder.encode(SEALED_PREFIX), nonce, body]);
  } finally {
    sodium.memzero(partKey);
  }
}

export type MeetingKeyKind = "owner" | "summary" | "transcript";
export type MeetingStartWrap = { email: string; kind: MeetingKeyKind; keyVersion: number; wrap: string };

const MEETING_KEY_KINDS: MeetingKeyKind[] = ["owner", "summary", "transcript"];
const MEETING_KEY_BYTES = 32;
const FINGERPRINT_LABEL = "zumzum/identity/v1";
const SAFETY_GROUPS = 6;
const SAFETY_GROUP_BYTES = 5;
const SAFETY_GROUP_MODULUS = 100_000;

export function meetingStartWraps(sodium: SodiumApi, key: OwnerKey, boxPublicKey: Uint8Array): MeetingStartWrap[] {
  return MEETING_KEY_KINDS.map((kind) => {
    const meetingKey = sodium.randombytes_buf(MEETING_KEY_BYTES);
    try {
      return { email: key.email, kind, keyVersion: key.version, wrap: toBase64Url(sodium, sodium.crypto_box_seal(meetingKey, boxPublicKey)) };
    } finally {
      sodium.memzero(meetingKey);
    }
  });
}

export async function safetyCode(sodium: SodiumApi, publicIdentity: string): Promise<string> {
  const identity = decodeIdentity(sodium, publicIdentity);
  if (!identity) throw new Error("invalid public identity");
  const fingerprint = new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", concat([encoder.encode(FINGERPRINT_LABEL), identity])));
  const groups: string[] = [];
  for (let group = 0; group < SAFETY_GROUPS; group += 1) {
    let value = 0;
    for (const byte of fingerprint.subarray(group * SAFETY_GROUP_BYTES, (group + 1) * SAFETY_GROUP_BYTES)) value = value * 256 + byte;
    groups.push(String(value % SAFETY_GROUP_MODULUS).padStart(5, "0"));
  }
  return groups.join(" ");
}

export function audioPartPlain(header: AudioPartHeader, audio: Uint8Array): Uint8Array<ArrayBuffer> {
  const headerBytes = encoder.encode(JSON.stringify(header));
  return concat([uint32(headerBytes.byteLength), headerBytes, audio]);
}

export function transcriptPartPlain(take: number, lines: TranscriptLine[]): Uint8Array<ArrayBuffer> {
  return concat([encoder.encode(JSON.stringify({ v: 1, take, lines }))]);
}

export function readAudioPartPlain(plain: Uint8Array): { header: AudioPartHeader; audio: Uint8Array } {
  const length = new DataView(plain.buffer, plain.byteOffset, HEADER_LENGTH_BYTES).getUint32(0, false);
  const header = JSON.parse(new TextDecoder().decode(plain.subarray(HEADER_LENGTH_BYTES, HEADER_LENGTH_BYTES + length))) as AudioPartHeader;
  return { header, audio: plain.subarray(HEADER_LENGTH_BYTES + length) };
}
