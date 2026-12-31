import { IDENTITY_SECRET_BYTES } from "./browser-link";

export type VaultSecret = { identitySecret: Uint8Array; browserToken: string };

export type VaultEntry = { email: string; keyVersion: number; browserId: string } & VaultSecret;

type StoredVault = { email: string; keyVersion: number; browserId: string; wrappingKey: CryptoKey; iv: Uint8Array; data: ArrayBuffer };

const DATABASE = "zumzum-vault";
const STORE = "vault";
const ENTRY = "browser";
const IV_BYTES = 12;
const encoder = new TextEncoder();
const decoder = new TextDecoder("utf-8", { fatal: true });

export function createWrappingKey(): Promise<CryptoKey> {
  return globalThis.crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, ["encrypt", "decrypt"]);
}

export async function sealVaultSecret(wrappingKey: CryptoKey, secret: VaultSecret): Promise<{ iv: Uint8Array<ArrayBuffer>; data: ArrayBuffer }> {
  if (secret.identitySecret.byteLength !== IDENTITY_SECRET_BYTES) throw new Error("invalid identity secret");
  const token = encoder.encode(secret.browserToken);
  const plain = new Uint8Array(IDENTITY_SECRET_BYTES + token.byteLength);
  plain.set(secret.identitySecret, 0);
  plain.set(token, IDENTITY_SECRET_BYTES);
  const iv = globalThis.crypto.getRandomValues(new Uint8Array(IV_BYTES));
  try {
    return { iv, data: await globalThis.crypto.subtle.encrypt({ name: "AES-GCM", iv }, wrappingKey, plain) };
  } finally {
    plain.fill(0);
  }
}

export async function openVaultSecret(wrappingKey: CryptoKey, sealed: { iv: Uint8Array; data: ArrayBuffer }): Promise<VaultSecret> {
  const plain = new Uint8Array(await globalThis.crypto.subtle.decrypt({ name: "AES-GCM", iv: new Uint8Array(sealed.iv) }, wrappingKey, sealed.data));
  try {
    if (plain.byteLength <= IDENTITY_SECRET_BYTES) throw new Error("invalid vault");
    return { identitySecret: plain.slice(0, IDENTITY_SECRET_BYTES), browserToken: decoder.decode(plain.subarray(IDENTITY_SECRET_BYTES)) };
  } finally {
    plain.fill(0);
  }
}

function request<Result>(action: IDBRequest<Result>): Promise<Result> {
  return new Promise((resolve, reject) => {
    action.onsuccess = () => resolve(action.result);
    action.onerror = () => reject(action.error ?? new Error("indexeddb"));
  });
}

function openDatabase(): Promise<IDBDatabase> {
  const opening = globalThis.indexedDB.open(DATABASE, 1);
  opening.onupgradeneeded = () => {
    if (!opening.result.objectStoreNames.contains(STORE)) opening.result.createObjectStore(STORE);
  };
  return request(opening);
}

function completed(transaction: IDBTransaction): Promise<void> {
  return new Promise((resolve, reject) => {
    transaction.oncomplete = () => resolve();
    transaction.onerror = () => reject(transaction.error ?? new Error("indexeddb"));
    transaction.onabort = () => reject(transaction.error ?? new Error("indexeddb aborted"));
  });
}

async function withStore<Result>(mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<Result>): Promise<Result> {
  const database = await openDatabase();
  try {
    const transaction = database.transaction(STORE, mode);
    const done = completed(transaction);
    const [result] = await Promise.all([request(work(transaction.objectStore(STORE))), done]);
    return result;
  } finally {
    database.close();
  }
}

export function vaultAvailable(): boolean {
  return typeof globalThis.indexedDB !== "undefined" && typeof globalThis.crypto?.subtle !== "undefined";
}

export async function saveVault(entry: VaultEntry): Promise<void> {
  const wrappingKey = await createWrappingKey();
  const sealed = await sealVaultSecret(wrappingKey, entry);
  const stored: StoredVault = { email: entry.email.trim().toLowerCase(), keyVersion: entry.keyVersion, browserId: entry.browserId, wrappingKey, ...sealed };
  await withStore("readwrite", (store) => store.put(stored, ENTRY));
}

export async function wipeVault(): Promise<void> {
  if (!vaultAvailable()) return;
  await withStore("readwrite", (store) => store.delete(ENTRY));
}

export async function loadVault(email: string): Promise<VaultEntry | null> {
  if (!vaultAvailable()) return null;
  const stored = (await withStore("readonly", (store) => store.get(ENTRY))) as StoredVault | undefined;
  if (!stored) return null;
  if (stored.email !== email.trim().toLowerCase()) {
    await wipeVault();
    return null;
  }
  try {
    const secret = await openVaultSecret(stored.wrappingKey, stored);
    return { email: stored.email, keyVersion: stored.keyVersion, browserId: stored.browserId, ...secret };
  } catch {
    await wipeVault();
    return null;
  }
}
