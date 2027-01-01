import { beforeAll, describe, expect, it } from "vitest";
import { listSealedParts } from "@/lib/sealed-part-queue";
import { newSealedSession, prepareSealedOwner, recordingStartBody, sealAudioFile, splitTranscript } from "@/lib/sealed-recording";
import {
  audioPartPlain,
  boxPublicKeyOf,
  checkOwnerKey,
  contentAad,
  loadSodium,
  MAX_AUDIO_SLICE_BYTES,
  MAX_PART_TITLE_CHARS,
  meetingStartWraps,
  MAX_WEB_PART_BYTES,
  partTitle,
  readAudioPartPlain,
  safetyCode,
  sealWebPart,
  signedMessage,
  toBase64Url,
  transcriptPartPlain,
  webPartField,
  WEB_PART_OVERHEAD,
  type OwnerKey,
  type SodiumApi,
} from "@/lib/web-seal";

type Person = { box: { publicKey: Uint8Array; privateKey: Uint8Array }; sign: { publicKey: Uint8Array; privateKey: Uint8Array }; identity: Uint8Array };

let sodium: SodiumApi;

function person(): Person {
  const box = sodium.crypto_box_keypair();
  const sign = sodium.crypto_sign_keypair();
  const identity = new Uint8Array(64);
  identity.set(box.publicKey, 0);
  identity.set(sign.publicKey, 32);
  return { box, sign, identity };
}

function keyOf(owner: Person, email: string, version = 1, endorsedBy?: Person): OwnerKey {
  const statement = new Uint8Array([...owner.identity, ...new TextEncoder().encode(email)]);
  const signature = sodium.crypto_sign_detached(signedMessage("account", statement), owner.sign.privateKey);
  let endorsement: string | null = null;
  if (endorsedBy) {
    const versionBytes = new Uint8Array(4);
    new DataView(versionBytes.buffer).setUint32(0, version, false);
    endorsement = toBase64Url(sodium, sodium.crypto_sign_detached(signedMessage("key-change", new Uint8Array([...owner.identity, ...versionBytes])), endorsedBy.sign.privateKey));
  }
  return { email, version, publicIdentity: toBase64Url(sodium, owner.identity), accountSignature: toBase64Url(sodium, signature), endorsement };
}

function open(sealed: Uint8Array, owner: Person, meetingId: string, field: string): Uint8Array {
  const partKey = sodium.crypto_box_seal_open(sealed.subarray(0, 80), owner.box.publicKey, owner.box.privateKey);
  expect(new TextDecoder().decode(sealed.subarray(80, 87))).toBe("e2e:v1:");
  const nonce = sealed.subarray(87, 111);
  return sodium.crypto_aead_xchacha20poly1305_ietf_decrypt(null, sealed.subarray(111), contentAad(meetingId, field), nonce, partKey);
}

describe("the browser seals recording parts to the owner's public key", () => {
  beforeAll(async () => {
    sodium = await loadSodium();
  });

  it("opens only with the owner's key and only for the same meeting, kind, source and part", () => {
    const lia = person();
    const plain = audioPartPlain({ v: 1, take: 0, part: 3, startedAt: 1_765_000_000_000, offsetMs: 90_000, mime: "audio/webm;codecs=opus" }, new Uint8Array([1, 2, 3, 4]));
    const sealed = sealWebPart(sodium, { meetingId: "m-1", kind: "audio", source: "mic", seq: 3, plain, boxPublicKey: lia.box.publicKey });
    expect(sealed.byteLength).toBe(plain.byteLength + WEB_PART_OVERHEAD);
    const opened = readAudioPartPlain(open(sealed, lia, "m-1", "web/audio/mic/3"));
    expect(opened.header).toEqual({ v: 1, take: 0, part: 3, startedAt: 1_765_000_000_000, offsetMs: 90_000, mime: "audio/webm;codecs=opus" });
    expect([...opened.audio]).toEqual([1, 2, 3, 4]);
    expect(() => open(sealed, lia, "m-1", "web/audio/mic/4")).toThrow();
    expect(() => open(sealed, lia, "m-2", "web/audio/mic/3")).toThrow();
    expect(() => open(sealed, lia, "m-1", "web/audio/tab/3")).toThrow();
    expect(() => open(sealed, person(), "m-1", "web/audio/mic/3")).toThrow();
  });

  it("names the field the same way the app opens it", () => {
    expect(webPartField("transcript", "tab", 12)).toBe("web/transcript/tab/12");
    const aad = contentAad("ab", "c");
    expect(new TextDecoder().decode(aad.subarray(0, 17))).toBe("zumzum/content/v1");
    expect([...aad.subarray(17)]).toEqual([0, 0, 0, 2, 97, 98, 0, 0, 0, 1, 99]);
  });

  it("refuses a part that would pass the 2 MiB limit of the server", () => {
    const lia = person();
    const tooBig = new Uint8Array(MAX_WEB_PART_BYTES - WEB_PART_OVERHEAD + 1);
    expect(() => sealWebPart(sodium, { meetingId: "m-1", kind: "audio", source: "mic", seq: 0, plain: tooBig, boxPublicKey: lia.box.publicKey })).toThrow();
  });

  it("splits a shared audio into sealed parts that join back into the same file", async () => {
    const lia = person();
    const key = keyOf(lia, "lia.moreira@exemplo.com");
    const session = newSealedSession("m-shared", { sodium, key, boxPublicKey: boxPublicKeyOf(sodium, key) });
    const audio = new Uint8Array(MAX_AUDIO_SLICE_BYTES * 2 + 10).map((_, index) => index % 251);
    await sealAudioFile(session, { audio: new Blob([audio]), mime: "audio/ogg", startedAt: 1_765_000_000_000 });
    const parts = (await listSealedParts()).filter((part) => part.meetingId === "m-shared");
    expect(parts.map(({ kind, source, seq, keyVersion }) => ({ kind, source, seq, keyVersion }))).toEqual([0, 1, 2].map((seq) => ({ kind: "audio", source: "mic", seq, keyVersion: 1 })));
    const opened = await Promise.all(parts.map(async (part) => readAudioPartPlain(open(new Uint8Array(await part.sealed.arrayBuffer()), lia, "m-shared", `web/audio/mic/${part.seq}`))));
    expect(opened.map(({ header }) => header)).toEqual([0, 1, 2].map((part) => ({ v: 1, take: 0, part, startedAt: 1_765_000_000_000, offsetMs: 0, mime: "audio/ogg" })));
    expect(Buffer.concat(opened.map((part) => part.audio)).equals(Buffer.from(audio))).toBe(true);
  });

  it("carries the call title sealed inside the audio header, never in the clear", () => {
    const lia = person();
    const plain = audioPartPlain({ v: 1, take: 0, part: 0, startedAt: 1_765_000_000_000, offsetMs: 0, mime: "audio/webm", title: "Daily do time" }, new Uint8Array([9]));
    const sealed = sealWebPart(sodium, { meetingId: "m-1", kind: "audio", source: "tab", seq: 0, plain, boxPublicKey: lia.box.publicKey });
    expect(new TextDecoder().decode(sealed)).not.toContain("Daily");
    expect(readAudioPartPlain(open(sealed, lia, "m-1", "web/audio/tab/0")).header.title).toBe("Daily do time");
  });

  it("cleans the call title and keeps a full slice with the longest title under the limit", () => {
    expect(partTitle("  Daily\n  do\ttime ")).toBe("Daily do time");
    expect(partTitle("   ")).toBeUndefined();
    expect(partTitle(undefined)).toBeUndefined();
    const longest = partTitle("\"\u00e7\u00e3o".repeat(MAX_PART_TITLE_CHARS)) ?? "";
    expect(longest.length).toBe(MAX_PART_TITLE_CHARS);
    const plain = audioPartPlain({ v: 1, take: 99_999, part: 0, startedAt: 1_765_000_000_000, offsetMs: 0, mime: "audio/webm;codecs=opus", title: longest }, new Uint8Array(MAX_AUDIO_SLICE_BYTES));
    expect(plain.byteLength + WEB_PART_OVERHEAD).toBeLessThanOrEqual(MAX_WEB_PART_BYTES);
  });

  it("keeps transcript parts under the limit by splitting the lines", () => {
    const line = { speaker: 1, text: "palavra ".repeat(2_000), startMs: 0, endMs: 1_000 };
    const lines = Array.from({ length: 400 }, (_, index) => ({ ...line, startMs: index * 1_000 }));
    const chunks = splitTranscript(0, lines);
    expect(chunks.length).toBeGreaterThan(1);
    expect(chunks.flat()).toEqual(lines);
    for (const chunk of chunks) expect(transcriptPartPlain(0, chunk).byteLength + WEB_PART_OVERHEAD).toBeLessThanOrEqual(MAX_WEB_PART_BYTES);
  });
});

describe("the browser pins the owner's key on first use", () => {
  beforeAll(async () => {
    sodium = await loadSodium();
  });

  it("trusts the first key signed for the account and the same key later", () => {
    const lia = person();
    const key = keyOf(lia, "lia.moreira@exemplo.com");
    const first = checkOwnerKey(sodium, key, null);
    expect(first.status).toBe("first");
    expect(checkOwnerKey(sodium, key, first.status === "first" ? first.pin : null).status).toBe("trusted");
    expect(boxPublicKeyOf(sodium, key)).toEqual(lia.box.publicKey);
  });

  it("refuses a key signed for another account", () => {
    const key = keyOf(person(), "caio.tavares@exemplo.com");
    expect(checkOwnerKey(sodium, { ...key, email: "lia.moreira@exemplo.com" }, null).status).toBe("invalid");
  });

  it("follows a new key endorsed by the pinned one and warns about any other change", () => {
    const old = person();
    const pinned = { version: 1, publicIdentity: toBase64Url(sodium, old.identity) };
    const next = person();
    expect(checkOwnerKey(sodium, keyOf(next, "lia.moreira@exemplo.com", 2, old), pinned).status).toBe("rotated");
    expect(checkOwnerKey(sodium, keyOf(next, "lia.moreira@exemplo.com", 2), pinned).status).toBe("changed");
    expect(checkOwnerKey(sodium, keyOf(next, "lia.moreira@exemplo.com", 2, person()), pinned).status).toBe("changed");
    expect(checkOwnerKey(sodium, keyOf(next, "lia.moreira@exemplo.com", 3, old), pinned).status).toBe("changed");
  });
});

describe("the browser never falls back to open audio for an account that has end-to-end on", () => {
  const answer = (status: number, body: unknown): typeof fetch => (async () => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } })) as typeof fetch;

  it("refuses to record when the account has end-to-end on but no key yet", async () => {
    const outcome = await prepareSealedOwner(answer(404, { error: "no-key", message: "Abra o ZumZum no computador para criar a sua chave." }));
    expect(outcome).toEqual({ kind: "refused", message: "Abra o ZumZum no computador para criar a sua chave." });
  });

  it("refuses when the key route answers 404 for any reason other than a missing key", async () => {
    expect((await prepareSealedOwner(answer(404, { error: "not-found", message: "Não encontrei." }))).kind).toBe("refused");
    expect((await prepareSealedOwner(answer(404, null))).kind).toBe("refused");
  });

  it("refuses when the key route fails on the server or the network is down", async () => {
    expect((await prepareSealedOwner(answer(500, {}))).kind).toBe("refused");
    expect((await prepareSealedOwner(answer(503, { error: "unavailable" }))).kind).toBe("refused");
    const offline = (async () => {
      throw new TypeError("Failed to fetch");
    }) as typeof fetch;
    expect((await prepareSealedOwner(offline)).kind).toBe("refused");
  });

  it("refuses instead of throwing when the key answer is broken", async () => {
    expect((await prepareSealedOwner(answer(200, { email: 1 }))).kind).toBe("refused");
    const broken = (async () => new Response("not json", { status: 200 })) as typeof fetch;
    expect((await prepareSealedOwner(broken)).kind).toBe("refused");
  });
});

describe("the browser starts the meeting sealed and shows the app's safety code", () => {
  let sodium: SodiumApi;

  beforeAll(async () => {
    sodium = await loadSodium();
  });

  it("wraps three fresh meeting keys to the owner, 80 bytes each", () => {
    const box = sodium.crypto_box_keypair();
    const key: OwnerKey = { email: "lia.moreira@exemplo.com", version: 3, publicIdentity: "", accountSignature: "", endorsement: null };
    const wraps = meetingStartWraps(sodium, key, box.publicKey);
    expect(wraps.map((wrap) => [wrap.email, wrap.kind, wrap.keyVersion])).toEqual([
      ["lia.moreira@exemplo.com", "owner", 3],
      ["lia.moreira@exemplo.com", "summary", 3],
      ["lia.moreira@exemplo.com", "transcript", 3],
    ]);
    const opened = wraps.map((wrap) => sodium.crypto_box_seal_open(sodium.from_base64(wrap.wrap, sodium.base64_variants.URLSAFE_NO_PADDING), box.publicKey, box.privateKey));
    expect(wraps.every((wrap) => sodium.from_base64(wrap.wrap, sodium.base64_variants.URLSAFE_NO_PADDING).byteLength === 80)).toBe(true);
    expect(new Set(opened.map((bytes) => sodium.to_hex(bytes))).size).toBe(3);
  });

  it("names the calendar event on a sealed start and keeps the call title out of it", () => {
    const box = sodium.crypto_box_keypair();
    const key: OwnerKey = { email: "lia.moreira@exemplo.com", version: 1, publicIdentity: "", accountSignature: "", endorsement: null };
    const start = { sources: ["mic"], onEndFolderId: null, title: "Daily do time", calendarEventId: "evt_42abc" };
    const sealedBody = recordingStartBody(start, meetingStartWraps(sodium, key, box.publicKey));
    expect(sealedBody).toMatchObject({ sources: ["mic"], onEndFolderId: null, calendarEventId: "evt_42abc", e2e: { fields: {} } });
    expect(JSON.stringify(sealedBody)).not.toContain("Daily");
    expect(recordingStartBody(start)).toEqual(start);
    expect(JSON.stringify(recordingStartBody({ sources: [], onEndFolderId: null }, []))).not.toContain("calendarEventId");
  });

  it("gives the same safety code as the app for the same identity", async () => {
    const identity = "E75P6uryBMf9M1j8nAByGIHRdCeBKCJ-xnTzf3_pe239FyQ4WqDHW2T7eM1gL6HZkf3r92sTxY7XAurINen2GA";
    expect(await safetyCode(sodium, identity)).toBe("19395 13586 75255 50424 30663 97787");
  });
});
