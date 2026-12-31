import { createCipheriv, createDecipheriv, createHmac, hkdfSync, randomBytes } from "node:crypto";

export const SEALED_PREFIX = "enc:v1:";
export const SEALED_JSON_FIELD = "sealed";

const PREFIX_BYTES = Buffer.from(SEALED_PREFIX, "utf8");
const NONCE_BYTES = 12;
const TAG_BYTES = 16;
const KEY_BYTES = 32;
const LOCAL_WRAP_PREFIX = "local:v1:";
const KMS_WRAP_PREFIX = "kms:v1:";
const DEFAULT_CACHE_SECONDS = 300;
const MAX_CACHED_KEYS = 5000;

export function notesVisibleFields(generated) {
  return {
    templateName: typeof generated?.templateName === "string" ? generated.templateName : null,
    taskCount: Array.isArray(generated?.tasks) ? generated.tasks.length : 0,
  };
}

export function contentEncryptionOn(env = process.env) {
  return env.AVEIA_CONTENT_ENCRYPTION?.trim().toLowerCase() === "on";
}

export function isSealedText(value) {
  return typeof value === "string" && value.startsWith(SEALED_PREFIX);
}

export function isSealedBytes(value) {
  if (!value || value.length < PREFIX_BYTES.length) return false;
  for (let index = 0; index < PREFIX_BYTES.length; index += 1) {
    if (value[index] !== PREFIX_BYTES[index]) return false;
  }
  return true;
}

export function isSealedJson(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) && isSealedText(value[SEALED_JSON_FIELD]);
}

function deriveKeys(dataKey) {
  const material = Buffer.from(dataKey);
  if (material.length !== KEY_BYTES) throw new Error("content data key must have 32 bytes");
  const salt = Buffer.alloc(0);
  return {
    encrypt: Buffer.from(hkdfSync("sha256", material, salt, "aveia/content/v1/encrypt", KEY_BYTES)),
    label: Buffer.from(hkdfSync("sha256", material, salt, "aveia/content/v1/label", KEY_BYTES)),
  };
}

function encryptWith(key, plain, nonce) {
  const cipher = createCipheriv("aes-256-gcm", key, nonce);
  const body = Buffer.concat([cipher.update(plain), cipher.final()]);
  return Buffer.concat([nonce, body, cipher.getAuthTag()]);
}

function decryptWith(key, packed, aad) {
  if (packed.length < NONCE_BYTES + TAG_BYTES) return null;
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, packed.subarray(0, NONCE_BYTES));
    if (aad) decipher.setAAD(aad);
    decipher.setAuthTag(packed.subarray(packed.length - TAG_BYTES));
    return Buffer.concat([decipher.update(packed.subarray(NONCE_BYTES, packed.length - TAG_BYTES)), decipher.final()]);
  } catch {
    return null;
  }
}

export function contentCipher(dataKey) {
  const keys = deriveKeys(dataKey);
  const sealText = (text, nonce) => `${SEALED_PREFIX}${encryptWith(keys.encrypt, Buffer.from(text, "utf8"), nonce).toString("base64url")}`;
  const tryOpen = (value) => {
    if (!isSealedText(value)) return null;
    const plain = decryptWith(keys.encrypt, Buffer.from(value.slice(SEALED_PREFIX.length), "base64url"));
    return plain === null ? null : plain.toString("utf8");
  };
  const open = (value) => {
    if (typeof value !== "string" || !isSealedText(value)) return value;
    return tryOpen(value) ?? value;
  };
  return {
    sealed: true,
    seal(text) {
      if (typeof text !== "string" || text === "") return text;
      return sealText(text, randomBytes(NONCE_BYTES));
    },
    label(text) {
      if (typeof text !== "string" || text === "") return text;
      const plain = Buffer.from(text, "utf8");
      return sealText(text, createHmac("sha256", keys.label).update(plain).digest().subarray(0, NONCE_BYTES));
    },
    open,
    tryOpen,
    sealBytes(bytes) {
      return Buffer.concat([PREFIX_BYTES, encryptWith(keys.encrypt, Buffer.from(bytes), randomBytes(NONCE_BYTES))]);
    },
    openBytes(bytes) {
      if (!isSealedBytes(bytes)) return bytes;
      const plain = decryptWith(keys.encrypt, Buffer.from(bytes).subarray(PREFIX_BYTES.length));
      if (plain === null) throw new Error("sealed bytes did not open with this content key");
      return new Uint8Array(plain);
    },
    sealJson(value, visible = {}) {
      if (value === null || value === undefined) return null;
      return { ...visible, [SEALED_JSON_FIELD]: sealText(JSON.stringify(value), randomBytes(NONCE_BYTES)) };
    },
    openJson(value) {
      if (!isSealedJson(value)) return value ?? null;
      const text = tryOpen(value[SEALED_JSON_FIELD]);
      return text === null ? null : JSON.parse(text);
    },
  };
}

export const PLAIN_CONTENT = {
  sealed: false,
  seal: (text) => text,
  label: (text) => text,
  open: (value) => value,
  tryOpen: () => null,
  sealBytes: (bytes) => bytes,
  openBytes(bytes) {
    if (isSealedBytes(bytes)) throw new Error("sealed bytes found where the content has no key");
    return bytes;
  },
  sealJson: (value) => value ?? null,
  openJson: (value) => (isSealedJson(value) ? null : (value ?? null)),
};

function canonicalContext(context) {
  return Object.keys(context)
    .sort()
    .map((name) => `${name}=${context[name]}`)
    .join("&");
}

function localMasterKey(env) {
  if (env.NODE_ENV === "production") throw new Error("the local content key provider is for development and tests only");
  const raw = env.AVEIA_CONTENT_LOCAL_KEY?.trim();
  const key = raw ? Buffer.from(raw, "base64") : null;
  if (!key || key.length !== KEY_BYTES) throw new Error("AVEIA_CONTENT_LOCAL_KEY must be 32 bytes in base64");
  return key;
}

function kmsRegion(env) {
  const region = env.AVEIA_CONTENT_KMS_REGION?.trim() || env.AWS_REGION?.trim() || env.AWS_DEFAULT_REGION?.trim();
  if (!region) throw new Error("the kms content key provider needs AVEIA_CONTENT_KMS_REGION or AWS_REGION");
  return region;
}

function kmsKeyId(env) {
  const keyId = env.AVEIA_CONTENT_KMS_KEY_ID?.trim();
  if (!keyId) throw new Error("the kms content key provider needs AVEIA_CONTENT_KMS_KEY_ID");
  return keyId;
}

const kmsClients = new Map();

async function kmsClient(region) {
  let client = kmsClients.get(region);
  if (!client) {
    const { KMSClient } = await import("@aws-sdk/client-kms");
    client = new KMSClient({ region });
    kmsClients.set(region, client);
  }
  return client;
}

export function contentKeyProviderName(env = process.env) {
  const name = env.AVEIA_CONTENT_KEY_PROVIDER?.trim().toLowerCase();
  if (name === "kms" || name === "local") return name;
  throw new Error("AVEIA_CONTENT_KEY_PROVIDER must be kms or local");
}

export async function generateContentKey(context, env = process.env) {
  const provider = contentKeyProviderName(env);
  if (provider === "local") {
    const plain = randomBytes(KEY_BYTES);
    const nonce = randomBytes(NONCE_BYTES);
    const cipher = createCipheriv("aes-256-gcm", localMasterKey(env), nonce);
    cipher.setAAD(Buffer.from(canonicalContext(context), "utf8"));
    const body = Buffer.concat([cipher.update(plain), cipher.final()]);
    return { plain, wrapped: `${LOCAL_WRAP_PREFIX}${Buffer.concat([nonce, body, cipher.getAuthTag()]).toString("base64url")}` };
  }
  const { GenerateDataKeyCommand } = await import("@aws-sdk/client-kms");
  const client = await kmsClient(kmsRegion(env));
  const result = await client.send(new GenerateDataKeyCommand({ KeyId: kmsKeyId(env), KeySpec: "AES_256", EncryptionContext: context }));
  if (!result.Plaintext || !result.CiphertextBlob) throw new Error("KMS did not return a data key");
  return { plain: Buffer.from(result.Plaintext), wrapped: `${KMS_WRAP_PREFIX}${Buffer.from(result.CiphertextBlob).toString("base64")}` };
}

export async function unwrapContentKey(wrapped, context, env = process.env) {
  if (wrapped.startsWith(LOCAL_WRAP_PREFIX)) {
    const plain = decryptWith(localMasterKey(env), Buffer.from(wrapped.slice(LOCAL_WRAP_PREFIX.length), "base64url"), Buffer.from(canonicalContext(context), "utf8"));
    if (!plain) throw new Error("the local content key did not open this data key");
    return plain;
  }
  if (wrapped.startsWith(KMS_WRAP_PREFIX)) {
    const { DecryptCommand } = await import("@aws-sdk/client-kms");
    const client = await kmsClient(kmsRegion(env));
    const result = await client.send(
      new DecryptCommand({ CiphertextBlob: Buffer.from(wrapped.slice(KMS_WRAP_PREFIX.length), "base64"), KeyId: kmsKeyId(env), EncryptionContext: context }),
    );
    if (!result.Plaintext) throw new Error("KMS did not return the data key");
    return Buffer.from(result.Plaintext);
  }
  throw new Error("unknown content key format");
}

const cachedCiphers = new Map();
const pendingCiphers = new Map();

function cacheMilliseconds(env) {
  const seconds = Number(env.AVEIA_CONTENT_KEY_CACHE_SECONDS);
  return (Number.isFinite(seconds) && seconds >= 0 ? seconds : DEFAULT_CACHE_SECONDS) * 1000;
}

function remember(cacheKey, cipher, env) {
  const ttl = cacheMilliseconds(env);
  if (ttl === 0) return;
  cachedCiphers.delete(cacheKey);
  cachedCiphers.set(cacheKey, { cipher, expiresAt: Date.now() + ttl });
  while (cachedCiphers.size > MAX_CACHED_KEYS) {
    const oldest = cachedCiphers.keys().next().value;
    cachedCiphers.delete(oldest);
  }
}

function cacheKeyOf(wrapped, context) {
  return `${canonicalContext(context)}|${wrapped}`;
}

export async function cipherForWrappedKey(wrapped, context, env = process.env) {
  const cacheKey = cacheKeyOf(wrapped, context);
  const hit = cachedCiphers.get(cacheKey);
  if (hit && hit.expiresAt > Date.now()) return hit.cipher;
  if (hit) cachedCiphers.delete(cacheKey);
  const pending = pendingCiphers.get(cacheKey);
  if (pending) return pending;
  const opening = unwrapContentKey(wrapped, context, env)
    .then((plain) => {
      const cipher = contentCipher(plain);
      plain.fill(0);
      remember(cacheKey, cipher, env);
      return cipher;
    })
    .finally(() => pendingCiphers.delete(cacheKey));
  pendingCiphers.set(cacheKey, opening);
  return opening;
}

export async function createContentKey(context, env = process.env) {
  const { plain, wrapped } = await generateContentKey(context, env);
  const cipher = contentCipher(plain);
  plain.fill(0);
  remember(cacheKeyOf(wrapped, context), cipher, env);
  return { wrapped, cipher };
}

export function forgetContentKeys() {
  cachedCiphers.clear();
  pendingCiphers.clear();
}
