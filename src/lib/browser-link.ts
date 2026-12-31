import { concat, fromBase64Url, lengthPrefixed, PUBLIC_IDENTITY_BYTES, signedMessage, toBase64Url, verifyAccountKey, type OwnerKey, type SodiumApi } from "./web-seal";

export const CODE_DIGITS = 8;
export const IDENTITY_SECRET_BYTES = 64;
const NONCE_BYTES = 32;
const BOX_KEY_BYTES = 32;
const SIGNATURE_BYTES = 64;
const LINK_PURPOSE = "device-link";
const COMMITMENT_LABEL = "zumzum/device-link/commitment/v1";
const CODE_LABEL = "zumzum/device-link/code/v1";
const CODE_MODULUS = 100_000_000n;
const CODE_GROUP = 10_000n;
const MAX_LABEL_CHARS = 80;

const encoder = new TextEncoder();

export type LinkRequest = { publicKey: Uint8Array; secretKey: Uint8Array; nonce: Uint8Array };

export type LinkOffer = { ephemeralPublic: string; commitment: string; label: string };

export class LinkRefused extends Error {
  constructor(message: string) {
    super(message);
    this.name = "LinkRefused";
  }
}

export function framed(parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  return concat(parts.map(lengthPrefixed));
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await globalThis.crypto.subtle.digest("SHA-256", concat([data])));
}

export function createLinkRequest(sodium: SodiumApi): LinkRequest {
  const pair = sodium.crypto_box_keypair();
  return { publicKey: pair.publicKey, secretKey: pair.privateKey, nonce: sodium.randombytes_buf(NONCE_BYTES) };
}

export function forgetLinkRequest(sodium: SodiumApi, request: LinkRequest): void {
  sodium.memzero(request.secretKey);
  sodium.memzero(request.nonce);
}

export async function linkCommitment(ephemeral: Uint8Array, requesterNonce: Uint8Array): Promise<Uint8Array> {
  return sha256(concat([encoder.encode(COMMITMENT_LABEL), framed([ephemeral, requesterNonce])]));
}

export async function linkCode(ephemeral: Uint8Array, requesterNonce: Uint8Array, approverNonce: Uint8Array): Promise<string> {
  if (approverNonce.byteLength !== NONCE_BYTES) throw new LinkRefused("O pedido mudou no servidor. Peça de novo.");
  const digest = await sha256(concat([encoder.encode(CODE_LABEL), framed([ephemeral, requesterNonce, approverNonce])]));
  const value = new DataView(digest.buffer, digest.byteOffset, 8).getBigUint64(0, false) % CODE_MODULUS;
  return `${String(value / CODE_GROUP).padStart(4, "0")} ${String(value % CODE_GROUP).padStart(4, "0")}`;
}

export async function linkOffer(sodium: SodiumApi, request: LinkRequest, label: string): Promise<LinkOffer> {
  return {
    ephemeralPublic: toBase64Url(sodium, request.publicKey),
    commitment: toBase64Url(sodium, await linkCommitment(request.publicKey, request.nonce)),
    label: [...label].slice(0, MAX_LABEL_CHARS).join(""),
  };
}

export function sameBytes(left: Uint8Array, right: Uint8Array): boolean {
  if (left.byteLength !== right.byteLength) return false;
  let difference = 0;
  for (let index = 0; index < left.byteLength; index += 1) difference |= left[index]! ^ right[index]!;
  return difference === 0;
}

export function publicIdentityOf(sodium: SodiumApi, secret: Uint8Array): Uint8Array<ArrayBuffer> {
  if (secret.byteLength !== IDENTITY_SECRET_BYTES) throw new LinkRefused("A chave que chegou não está no formato esperado. Peça de novo.");
  const boxPublic = sodium.crypto_scalarmult_base(secret.subarray(0, BOX_KEY_BYTES));
  const signing = sodium.crypto_sign_seed_keypair(secret.subarray(BOX_KEY_BYTES));
  try {
    return concat([boxPublic, signing.publicKey]);
  } finally {
    sodium.memzero(signing.privateKey);
  }
}

export function openLinkDelivery(
  sodium: SodiumApi,
  input: { request: LinkRequest; requestId: string; account: OwnerKey; sealed: string; signature: string },
): Uint8Array {
  if (!verifyAccountKey(sodium, input.account)) throw new LinkRefused("A chave da conta não confere. Peça de novo.");
  const identity = fromBase64Url(sodium, input.account.publicIdentity);
  if (identity.byteLength !== PUBLIC_IDENTITY_BYTES) throw new LinkRefused("A chave da conta não confere. Peça de novo.");
  const sealed = fromBase64Url(sodium, input.sealed);
  const signature = fromBase64Url(sodium, input.signature);
  const statement = framed([encoder.encode(input.requestId), input.request.publicKey, sealed]);
  const signed = signature.byteLength === SIGNATURE_BYTES && sodium.crypto_sign_verify_detached(signature, signedMessage(LINK_PURPOSE, statement), identity.subarray(BOX_KEY_BYTES));
  if (!signed) throw new LinkRefused("A chave que chegou não é a desta conta. Peça de novo.");
  let secret: Uint8Array;
  try {
    secret = sodium.crypto_box_seal_open(sealed, input.request.publicKey, input.request.secretKey);
  } catch {
    throw new LinkRefused("A chave que chegou não abre neste navegador. Peça de novo.");
  }
  if (!sameBytes(publicIdentityOf(sodium, secret), identity)) {
    sodium.memzero(secret);
    throw new LinkRefused("A chave que chegou não é a desta conta. Peça de novo.");
  }
  return secret;
}

export function browserLabel(userAgent: string, phoneApp?: string): string {
  const browser = phoneApp ? phoneApp.charAt(0).toUpperCase() + phoneApp.slice(1) : /Edg\//.test(userAgent) ? "Edge" : /Firefox\//.test(userAgent) ? "Firefox" : /Chrome\//.test(userAgent) ? "Chrome" : /Safari\//.test(userAgent) ? "Safari" : "Navegador";
  const system = /iPhone|iPad/.test(userAgent) ? "iPhone" : /Android/.test(userAgent) ? "Android" : /Mac OS X/.test(userAgent) ? "Mac" : /Windows/.test(userAgent) ? "Windows" : /Linux|X11/.test(userAgent) ? "Linux" : "";
  return system ? `${browser} no ${system}` : browser;
}
