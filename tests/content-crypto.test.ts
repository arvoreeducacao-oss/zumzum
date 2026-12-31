import { randomBytes } from "node:crypto";
import { afterEach, describe, expect, it } from "vitest";
import {
  cipherForWrappedKey,
  contentCipher,
  contentEncryptionOn,
  createContentKey,
  forgetContentKeys,
  generateContentKey,
  isSealedBytes,
  isSealedJson,
  isSealedText,
  notesVisibleFields,
  PLAIN_CONTENT,
  SEALED_PREFIX,
  unwrapContentKey,
} from "../scripts/lib/content-crypto.mjs";

const localEnv = (overrides: Record<string, string> = {}) => ({
  AVEIA_CONTENT_KEY_PROVIDER: "local",
  AVEIA_CONTENT_LOCAL_KEY: randomBytes(32).toString("base64"),
  NODE_ENV: "test",
  ...overrides,
});

afterEach(() => forgetContentKeys());

describe("content cipher", () => {
  const cipher = contentCipher(randomBytes(32));

  it("seals text with a versioned prefix and opens it back", () => {
    const sealed = cipher.seal("We agreed on the pilot in 5 schools.");
    expect(sealed.startsWith(SEALED_PREFIX)).toBe(true);
    expect(sealed).not.toContain("pilot");
    expect(isSealedText(sealed)).toBe(true);
    expect(cipher.open(sealed)).toBe("We agreed on the pilot in 5 schools.");
  });

  it("uses a fresh nonce for every sealed text", () => {
    expect(cipher.seal("same sentence")).not.toBe(cipher.seal("same sentence"));
  });

  it("labels the same speaker the same way inside one key and differently across keys", () => {
    const other = contentCipher(randomBytes(32));
    expect(cipher.label("Lia Moreira")).toBe(cipher.label("Lia Moreira"));
    expect(cipher.label("Lia Moreira")).not.toBe(cipher.label("Caio Tavares"));
    expect(other.label("Lia Moreira")).not.toBe(cipher.label("Lia Moreira"));
    expect(cipher.open(cipher.label("Lia Moreira"))).toBe("Lia Moreira");
  });

  it("keeps empty text empty so SQL can still tell blank from filled", () => {
    expect(cipher.seal("")).toBe("");
    expect(cipher.label("")).toBe("");
  });

  it("reads clear text as it is, so old rows and sealed rows live together", () => {
    expect(cipher.open("old text")).toBe("old text");
    expect(cipher.openJson({ summary: "old" })).toEqual({ summary: "old" });
    expect(cipher.openBytes(new Uint8Array([1, 2, 3]))).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("does not open text sealed with another key", () => {
    const other = contentCipher(randomBytes(32));
    const sealed = other.seal("secret");
    expect(cipher.tryOpen(sealed)).toBeNull();
    expect(cipher.open(sealed)).toBe(sealed);
  });

  it("seals bytes and refuses to open them with the wrong key", () => {
    const audio = randomBytes(64);
    const sealed = cipher.sealBytes(audio);
    expect(isSealedBytes(sealed)).toBe(true);
    expect(Buffer.from(cipher.openBytes(sealed))).toEqual(audio);
    expect(() => contentCipher(randomBytes(32)).openBytes(sealed)).toThrow();
    expect(() => PLAIN_CONTENT.openBytes(sealed)).toThrow();
  });

  it("seals JSON and keeps only the fields the database filters on", () => {
    const notes = { summary: "Secret summary", templateName: "Team meeting", tasks: [{ id: "a" }, { id: "b" }], sections: [] };
    const sealed = cipher.sealJson(notes, notesVisibleFields(notes)) as Record<string, unknown>;
    expect(isSealedJson(sealed)).toBe(true);
    expect(sealed.templateName).toBe("Team meeting");
    expect(sealed.taskCount).toBe(2);
    expect(JSON.stringify(sealed)).not.toContain("Secret summary");
    expect(cipher.openJson(sealed)).toEqual(notes);
  });

  it("leaves everything as it is without a key", () => {
    expect(PLAIN_CONTENT.sealed).toBe(false);
    expect(PLAIN_CONTENT.seal("text")).toBe("text");
    expect(PLAIN_CONTENT.label("Lia")).toBe("Lia");
    expect(PLAIN_CONTENT.sealJson({ a: 1 })).toEqual({ a: 1 });
  });
});

describe("content keys", () => {
  it("is off unless the flag says on", () => {
    expect(contentEncryptionOn({})).toBe(false);
    expect(contentEncryptionOn({ AVEIA_CONTENT_ENCRYPTION: "off" })).toBe(false);
    expect(contentEncryptionOn({ AVEIA_CONTENT_ENCRYPTION: " ON " })).toBe(true);
  });

  it("wraps a data key with the local key bound to the meeting", async () => {
    const env = localEnv();
    const { plain, wrapped } = await generateContentKey({ meetingId: "m1" }, env);
    expect(wrapped.startsWith("local:v1:")).toBe(true);
    expect(await unwrapContentKey(wrapped, { meetingId: "m1" }, env)).toEqual(plain);
    await expect(unwrapContentKey(wrapped, { meetingId: "m2" }, env)).rejects.toThrow();
  });

  it("refuses the local provider in production", async () => {
    await expect(generateContentKey({ meetingId: "m1" }, localEnv({ NODE_ENV: "production" }))).rejects.toThrow(/development and tests/);
  });

  it("asks for a key provider before making keys", async () => {
    await expect(generateContentKey({ meetingId: "m1" }, {})).rejects.toThrow(/AVEIA_CONTENT_KEY_PROVIDER/);
    await expect(generateContentKey({ meetingId: "m1" }, { AVEIA_CONTENT_KEY_PROVIDER: "kms" })).rejects.toThrow(/AVEIA_CONTENT_KMS/);
  });

  it("opens the same key from the cache without unwrapping again", async () => {
    const env = localEnv({ AVEIA_CONTENT_KEY_CACHE_SECONDS: "60" });
    const created = await createContentKey({ meetingId: "m1" }, env);
    const sealed = created.cipher.seal("speech");
    const cached = await cipherForWrappedKey(created.wrapped, { meetingId: "m1" }, { ...env, AVEIA_CONTENT_LOCAL_KEY: randomBytes(32).toString("base64") });
    expect(cached.open(sealed)).toBe("speech");
    forgetContentKeys();
    await expect(cipherForWrappedKey(created.wrapped, { meetingId: "m1" }, { ...env, AVEIA_CONTENT_LOCAL_KEY: randomBytes(32).toString("base64") })).rejects.toThrow();
    expect((await cipherForWrappedKey(created.wrapped, { meetingId: "m1" }, env)).open(sealed)).toBe("speech");
  });

  it("does not reuse a cached key for another meeting", async () => {
    const env = localEnv();
    const created = await createContentKey({ meetingId: "m1" }, env);
    await expect(cipherForWrappedKey(created.wrapped, { meetingId: "m2" }, env)).rejects.toThrow();
  });
});
