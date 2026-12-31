import { createCipheriv, createDecipheriv, createHash, createHmac, createPrivateKey, createPublicKey, diffieHellman, generateKeyPairSync, randomBytes, type KeyObject } from "node:crypto";

export const CHANNEL_SUITE = "HPKE-Base-X25519-HKDF-SHA256-AES-256-GCM";
export const CHANNEL_KEY_BYTES = 32;
export const AUDIO_IV_BYTES = 12;
export const AUDIO_TAG_BYTES = 16;
export const AUDIO_OVERHEAD_BYTES = AUDIO_IV_BYTES + AUDIO_TAG_BYTES;
export const ENVELOPE_BYTES = 80;

const KEM_SUITE = Buffer.from([0x4b, 0x45, 0x4d, 0x00, 0x20]);
const HPKE_SUITE = Buffer.from([0x48, 0x50, 0x4b, 0x45, 0x00, 0x20, 0x00, 0x01, 0x00, 0x02]);
const HPKE_VERSION = Buffer.from("HPKE-v1", "ascii");
const X25519_SPKI_PREFIX = Buffer.from("302a300506032b656e032100", "hex");
const X25519_PKCS8_PREFIX = Buffer.from("302e020100300506032b656e04220420", "hex");
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export type ChannelKey = { keyId: string; publicKey: Uint8Array };

export type SealedChannelAudio = { ciphertext: Buffer; envelope: string; sha256: string };

export function audioAad(audioId: string): Buffer {
  return Buffer.from(`colmeia:seal:v1:audio:${audioId}:content`, "ascii");
}

export function envelopeInfo(audioId: string, keyId: string): Buffer {
  return Buffer.from(`colmeia:envelope:v1:audio:${audioId}:content:channel:${keyId}`, "ascii");
}

export function channelFingerprint(publicKey: Uint8Array): string {
  const digest = createHash("sha256").update(`colmeia:fingerprint:v1:${Buffer.from(publicKey).toString("base64url")}`, "utf8").digest("hex").slice(0, 20);
  return digest.match(/.{4}/g)!.join("-");
}

export function isCanonicalUuid(value: string): boolean {
  return UUID_PATTERN.test(value);
}

function publicKeyObject(raw: Uint8Array): KeyObject {
  return createPublicKey({ key: Buffer.concat([X25519_SPKI_PREFIX, raw]), format: "der", type: "spki" });
}

function privateKeyObject(raw: Uint8Array): KeyObject {
  return createPrivateKey({ key: Buffer.concat([X25519_PKCS8_PREFIX, raw]), format: "der", type: "pkcs8" });
}

function rawPublicKey(key: KeyObject): Buffer {
  return key.export({ format: "der", type: "spki" }).subarray(X25519_SPKI_PREFIX.length);
}

function sharedPoint(privateKey: KeyObject, publicKey: KeyObject): Buffer {
  const point = diffieHellman({ privateKey, publicKey });
  if (point.every((byte) => byte === 0)) throw new Error("the channel key is not a valid X25519 key");
  return point;
}

function labeledExtract(suite: Buffer, salt: Buffer, label: string, ikm: Buffer): Buffer {
  return createHmac("sha256", salt).update(Buffer.concat([HPKE_VERSION, suite, Buffer.from(label, "ascii"), ikm])).digest();
}

function labeledExpand(suite: Buffer, prk: Buffer, label: string, info: Buffer, length: number): Buffer {
  const lengthBytes = Buffer.alloc(2);
  lengthBytes.writeUInt16BE(length);
  const labeledInfo = Buffer.concat([lengthBytes, HPKE_VERSION, suite, Buffer.from(label, "ascii"), info]);
  const blocks: Buffer[] = [];
  let previous = Buffer.alloc(0);
  for (let counter = 1; Buffer.concat(blocks).length < length; counter += 1) {
    previous = createHmac("sha256", prk).update(Buffer.concat([previous, labeledInfo, Buffer.from([counter])])).digest();
    blocks.push(previous);
  }
  return Buffer.concat(blocks).subarray(0, length);
}

function sharedSecret(point: Buffer, enc: Buffer, recipient: Buffer): Buffer {
  const prk = labeledExtract(KEM_SUITE, Buffer.alloc(0), "eae_prk", point);
  return labeledExpand(KEM_SUITE, prk, "shared_secret", Buffer.concat([enc, recipient]), 32);
}

function keySchedule(secretInput: Buffer, info: Buffer): { key: Buffer; nonce: Buffer } {
  const pskIdHash = labeledExtract(HPKE_SUITE, Buffer.alloc(0), "psk_id_hash", Buffer.alloc(0));
  const infoHash = labeledExtract(HPKE_SUITE, Buffer.alloc(0), "info_hash", info);
  const context = Buffer.concat([Buffer.from([0]), pskIdHash, infoHash]);
  const secret = labeledExtract(HPKE_SUITE, secretInput, "secret", Buffer.alloc(0));
  return { key: labeledExpand(HPKE_SUITE, secret, "key", context, 32), nonce: labeledExpand(HPKE_SUITE, secret, "base_nonce", context, 12) };
}

function gcmSeal(key: Buffer, nonce: Buffer, aad: Buffer, plain: Uint8Array): Buffer {
  const cipher = createCipheriv("aes-256-gcm", key, nonce, { authTagLength: AUDIO_TAG_BYTES });
  cipher.setAAD(aad);
  return Buffer.concat([cipher.update(plain), cipher.final(), cipher.getAuthTag()]);
}

function gcmOpen(key: Buffer, nonce: Buffer, aad: Buffer, sealed: Uint8Array): Buffer {
  const bytes = Buffer.from(sealed);
  if (bytes.length < AUDIO_TAG_BYTES) throw new Error("the sealed value is too short");
  const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: AUDIO_TAG_BYTES });
  decipher.setAAD(aad);
  decipher.setAuthTag(bytes.subarray(bytes.length - AUDIO_TAG_BYTES));
  return Buffer.concat([decipher.update(bytes.subarray(0, bytes.length - AUDIO_TAG_BYTES)), decipher.final()]);
}

export function hpkeSeal(recipientPublicKey: Uint8Array, info: Buffer, aad: Buffer, plain: Uint8Array): Buffer {
  if (recipientPublicKey.byteLength !== CHANNEL_KEY_BYTES) throw new Error("the channel key has 32 bytes");
  const recipient = Buffer.from(recipientPublicKey);
  const ephemeral = generateKeyPairSync("x25519");
  const enc = rawPublicKey(ephemeral.publicKey);
  const secret = sharedSecret(sharedPoint(ephemeral.privateKey, publicKeyObject(recipient)), enc, recipient);
  const { key, nonce } = keySchedule(secret, info);
  try {
    return Buffer.concat([enc, gcmSeal(key, nonce, aad, plain)]);
  } finally {
    key.fill(0);
    secret.fill(0);
  }
}

export function hpkeOpen(recipientPrivateKey: Uint8Array, info: Buffer, aad: Buffer, sealed: Uint8Array): Buffer {
  const bytes = Buffer.from(sealed);
  if (bytes.length < 32 + AUDIO_TAG_BYTES) throw new Error("the envelope is too short");
  const privateKey = privateKeyObject(recipientPrivateKey);
  const recipient = rawPublicKey(createPublicKey(privateKey));
  const enc = bytes.subarray(0, 32);
  const secret = sharedSecret(sharedPoint(privateKey, publicKeyObject(enc)), enc, recipient);
  const { key, nonce } = keySchedule(secret, info);
  try {
    return gcmOpen(key, nonce, aad, bytes.subarray(32));
  } finally {
    key.fill(0);
    secret.fill(0);
  }
}

export function sealChannelAudio(audio: Uint8Array, audioId: string, channel: ChannelKey): SealedChannelAudio {
  if (audio.byteLength === 0) throw new Error("the audio is empty");
  if (!isCanonicalUuid(audioId) || !isCanonicalUuid(channel.keyId)) throw new Error("audioId and keyId are lowercase UUIDs");
  const aad = audioAad(audioId);
  const contentKey = randomBytes(32);
  try {
    const iv = randomBytes(AUDIO_IV_BYTES);
    const ciphertext = Buffer.concat([iv, gcmSeal(contentKey, iv, aad, audio)]);
    const envelope = hpkeSeal(channel.publicKey, envelopeInfo(audioId, channel.keyId), aad, contentKey).toString("base64url");
    return { ciphertext, envelope, sha256: createHash("sha256").update(ciphertext).digest("hex") };
  } finally {
    contentKey.fill(0);
  }
}

export function openChannelAudio(ciphertext: Uint8Array, envelope: string, audioId: string, keyId: string, channelPrivateKey: Uint8Array): Buffer {
  const aad = audioAad(audioId);
  const contentKey = hpkeOpen(channelPrivateKey, envelopeInfo(audioId, keyId), aad, Buffer.from(envelope, "base64url"));
  try {
    const bytes = Buffer.from(ciphertext);
    if (bytes.length < AUDIO_OVERHEAD_BYTES + 1) throw new Error("the audio object is too short");
    return gcmOpen(contentKey, bytes.subarray(0, AUDIO_IV_BYTES), aad, bytes.subarray(AUDIO_IV_BYTES));
  } finally {
    contentKey.fill(0);
  }
}
