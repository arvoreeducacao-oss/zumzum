import { beforeAll, describe, expect, it, vi } from "vitest";
import { browserLabel, createLinkRequest, framed, linkCode, linkCommitment, linkOffer, LinkRefused, openLinkDelivery, publicIdentityOf } from "@/lib/browser-link";
import { createWrappingKey, openVaultSecret, sealVaultSecret } from "@/lib/browser-vault";
import { openOne, type BrowserKeys } from "@/lib/browser-session";
import { openHeadTitle, openMeeting, readSummary, TeamKeyRing, type Holder, type SealedMeeting, type TeamForKeys } from "@/lib/sealed-open";
import { concat, contentAad, lengthPrefixed, loadSodium, SEALED_PREFIX, signedMessage, toBase64Url, uint32, type OwnerKey, type SodiumApi } from "@/lib/web-seal";

const encoder = new TextEncoder();
const REQUEST_ID = "6f1d2c1e-8f3a-4a57-9c55-2b0f2d0c7a11";
const MEETING = "Abc123DEF456gh";

type Person = { email: string; secret: Uint8Array; identity: Uint8Array; key: OwnerKey };

let sodium: SodiumApi;

function person(email: string, version = 1): Person {
  const secret = concat([sodium.randombytes_buf(32), sodium.randombytes_buf(32)]);
  const identity = publicIdentityOf(sodium, secret);
  const accountSignature = sign(secret, "account", concat([identity, encoder.encode(email)]));
  return { email, secret, identity, key: { email, version, publicIdentity: toBase64Url(sodium, identity), accountSignature: toBase64Url(sodium, accountSignature), endorsement: null } };
}

function sign(secret: Uint8Array, purpose: string, statement: Uint8Array): Uint8Array {
  const pair = sodium.crypto_sign_seed_keypair(secret.subarray(32));
  return sodium.crypto_sign_detached(signedMessage(purpose, statement), pair.privateKey);
}

function seal(key: Uint8Array, scope: string, field: string, text: string): string {
  const nonce = sodium.randombytes_buf(24);
  const body = sodium.crypto_aead_xchacha20poly1305_ietf_encrypt(encoder.encode(text), contentAad(scope, field), null, nonce, key);
  return `${SEALED_PREFIX}${toBase64Url(sodium, concat([nonce, body]))}`;
}

function wrapFor(publicKey: Uint8Array, key: Uint8Array): string {
  return toBase64Url(sodium, sodium.crypto_box_seal(key, publicKey));
}

function holder(owner: Person): Holder {
  return { email: owner.email, keyVersion: owner.key.version, secret: owner.secret };
}

async function sha256(data: Uint8Array): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest("SHA-256", concat([data])));
}

beforeAll(async () => {
  sodium = await loadSodium();
});

describe("a browser receives the account key from an approving computer", () => {
  it("shows the same code the computer computes and opens the sealed key", async () => {
    const lia = person("lia.moreira@exemplo.com");
    const request = createLinkRequest(sodium);
    const offer = await linkOffer(sodium, request, "Chrome no Linux");
    expect(offer.commitment).toBe(toBase64Url(sodium, await linkCommitment(request.publicKey, request.nonce)));
    const approverNonce = sodium.randombytes_buf(32);
    const code = await linkCode(request.publicKey, request.nonce, approverNonce);
    expect(code).toMatch(/^\d{4} \d{4}$/);
    expect(await linkCode(request.publicKey, request.nonce, approverNonce)).toBe(code);
    expect(await linkCode(sodium.randombytes_buf(32), request.nonce, approverNonce)).not.toBe(code);
    const sealed = sodium.crypto_box_seal(lia.secret, request.publicKey);
    const signature = sign(lia.secret, "device-link", framed([encoder.encode(REQUEST_ID), request.publicKey, sealed]));
    const opened = openLinkDelivery(sodium, { request, requestId: REQUEST_ID, account: lia.key, sealed: toBase64Url(sodium, sealed), signature: toBase64Url(sodium, signature) });
    expect(Buffer.from(opened).equals(Buffer.from(lia.secret))).toBe(true);
  });

  it("refuses a key from another account, a swapped request and a forged account", () => {
    const lia = person("lia.moreira@exemplo.com");
    const stranger = person("caio.tavares@exemplo.com");
    const request = createLinkRequest(sodium);
    const strangerSealed = sodium.crypto_box_seal(stranger.secret, request.publicKey);
    const strangerSignature = sign(stranger.secret, "device-link", framed([encoder.encode(REQUEST_ID), request.publicKey, strangerSealed]));
    const attempt = (account: OwnerKey, sealed: Uint8Array, signature: Uint8Array, requestId = REQUEST_ID) => () =>
      openLinkDelivery(sodium, { request, requestId, account, sealed: toBase64Url(sodium, sealed), signature: toBase64Url(sodium, signature) });
    expect(attempt(lia.key, strangerSealed, strangerSignature)).toThrow(LinkRefused);
    const sealed = sodium.crypto_box_seal(lia.secret, request.publicKey);
    const signature = sign(lia.secret, "device-link", framed([encoder.encode(REQUEST_ID), request.publicKey, sealed]));
    expect(attempt(lia.key, sealed, signature, "another-request")).toThrow(LinkRefused);
    expect(attempt({ ...lia.key, email: "rui.lopes@exemplo.com" }, sealed, signature)).toThrow(LinkRefused);
    const other = createLinkRequest(sodium);
    const swapped = sodium.crypto_box_seal(lia.secret, other.publicKey);
    expect(attempt(lia.key, swapped, sign(lia.secret, "device-link", framed([encoder.encode(REQUEST_ID), request.publicKey, swapped])))).toThrow(LinkRefused);
  });

  it("names the browser and the system for the computer to show", () => {
    expect(browserLabel("Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36")).toBe("Chrome no Linux");
    expect(browserLabel("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.6; rv:133.0) Gecko/20100101 Firefox/133.0")).toBe("Firefox no Mac");
    expect(browserLabel("Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1")).toBe("Safari no iPhone");
    expect(browserLabel("curl/8.0")).toBe("Navegador");
    expect(browserLabel("Mozilla/5.0 (Linux; Android 16; SM-S921B; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/159.0.0.0 Mobile Safari/537.36", "app")).toBe("App no Android");
  });
});

describe("a linked browser opens sealed meetings", () => {
  it("opens the fields and the transcript with the keys wrapped for the account", async () => {
    const lia = person("lia.moreira@exemplo.com");
    const box = lia.identity.subarray(0, 32);
    const keys = { owner: sodium.randombytes_buf(32), summary: sodium.randombytes_buf(32), transcript: sodium.randombytes_buf(32) };
    const scope = MEETING.toLowerCase();
    const note = { summary: "Piloto em fevereiro.", sections: [{ title: "Decisões", items: [{ text: "Começar com três escolas.", mine: true }, { text: "<img src=x onerror=alert(1)>", mine: false }] }] };
    const meeting: SealedMeeting = {
      id: MEETING,
      fields: {
        title: seal(keys.summary, scope, "title", "Planejamento do semestre"),
        summary: seal(keys.summary, scope, "summary", JSON.stringify(note)),
        participants: seal(keys.summary, scope, "participants", JSON.stringify([{ name: "Lia Moreira", email: "lia.moreira@exemplo.com" }])),
        tasks: seal(keys.summary, scope, "tasks", JSON.stringify([{ id: "t1", text: "Fechar o cronograma", owner: "Lia", mine: true }])),
        speakers: seal(keys.transcript, scope, "speakers", JSON.stringify({ "0": "Lia", "1": "Rafael" })),
        ownerNotes: seal(keys.owner, scope, "ownerNotes", "Lembrar da rede municipal."),
      },
      wraps: (["owner", "summary", "transcript"] as const).map((kind) => ({ kind, keyVersion: 1, wrap: wrapFor(box, keys[kind]) })),
      teamWraps: [],
      blocks: [
        { minute: 1, sealed: seal(keys.transcript, scope, "transcript/1", JSON.stringify([{ speaker: 1, text: "Em fevereiro.", startMs: 61_000, endMs: 63_000 }])) },
        { minute: 0, sealed: seal(keys.transcript, scope, "transcript/0", JSON.stringify([{ speaker: 0, text: "Vamos começar.", startMs: 1_000, endMs: 2_000 }, { speaker: 0, text: " ", startMs: 3_000, endMs: 3_500 }])) },
        { minute: 2, sealed: seal(keys.transcript, scope, "transcript/9", "[]") },
      ],
    };
    const outcome = await openMeeting(sodium, meeting, holder(lia), null);
    expect(outcome.state).toBe("open");
    if (outcome.state !== "open") return;
    expect(outcome.meeting).toMatchObject({
      title: "Planejamento do semestre",
      participants: [{ name: "Lia Moreira", email: "lia.moreira@exemplo.com" }],
      summary: note,
      tasks: [{ id: "t1", text: "Fechar o cronograma", owner: "Lia", mine: true, done: false }],
      speakers: { "0": "Lia", "1": "Rafael" },
      ownerNotes: "Lembrar da rede municipal.",
      broken: ["transcript/2"],
    });
    expect(outcome.meeting.lines!.map((line) => line.text)).toEqual(["Vamos começar.", "Em fevereiro."]);
    expect(await openHeadTitle(sodium, { id: MEETING, fields: { title: meeting.fields.title! }, wrap: { keyVersion: 1, wrap: meeting.wraps[1]!.wrap } }, holder(lia), null)).toBe("Planejamento do semestre");
  });

  it("tells a recording without speech from one that still waits for its transcript", async () => {
    const lia = person("lia.moreira@exemplo.com");
    const transcript = sodium.randombytes_buf(32);
    const scope = MEETING.toLowerCase();
    const opened = async (blocks: SealedMeeting["blocks"]) => {
      const wraps = [{ kind: "transcript", keyVersion: 1, wrap: wrapFor(lia.identity.subarray(0, 32), transcript) }];
      const outcome = await openMeeting(sodium, { id: MEETING, fields: {}, wraps, teamWraps: [], blocks }, holder(lia), null);
      return outcome.state === "open" && outcome.meeting.silent;
    };
    const minute = (name: string, lines: unknown[]) => seal(transcript, scope, name, JSON.stringify(lines));
    expect(await opened([{ minute: 0, sealed: minute("transcript/0", []) }])).toBe(true);
    expect(await opened([{ minute: 0, sealed: minute("transcript/0", [{ speaker: 0, text: "Oi.", startMs: 0, endMs: 900 }]) }])).toBe(false);
    expect(await opened([{ minute: 0, sealed: minute("transcript/7", []) }])).toBe(false);
    expect(await opened([])).toBe(false);
  });

  it("does not open a field moved to another meeting or another field", async () => {
    const lia = person("lia.moreira@exemplo.com");
    const summary = sodium.randombytes_buf(32);
    const meeting: SealedMeeting = {
      id: MEETING,
      fields: { title: seal(summary, "outra-reuniao", "title", "Roubado"), summary: seal(summary, MEETING.toLowerCase(), "title", "{}") },
      wraps: [{ kind: "summary", keyVersion: 1, wrap: wrapFor(lia.identity.subarray(0, 32), summary) }],
      teamWraps: [],
    };
    const outcome = await openMeeting(sodium, meeting, holder(lia), null);
    expect(outcome.state === "open" && outcome.meeting).toMatchObject({ title: null, summary: null, broken: ["title", "summary"] });
  });

  it("says the meeting is locked or waits for the team key when no key opens", async () => {
    const lia = person("lia.moreira@exemplo.com");
    const stranger = person("caio.tavares@exemplo.com");
    const key = sodium.randombytes_buf(32);
    const base = { id: MEETING, fields: { title: seal(key, MEETING.toLowerCase(), "title", "x") } };
    expect(await openMeeting(sodium, { ...base, wraps: [{ kind: "summary", keyVersion: 1, wrap: wrapFor(stranger.identity.subarray(0, 32), key) }], teamWraps: [] }, holder(lia), null)).toEqual({ state: "locked" });
    const waiting = await openMeeting(sodium, { ...base, wraps: [], teamWraps: [{ kind: "summary", folderId: "team", teamKeyVersion: 1, wrap: "AAAA" }] }, holder(lia), new TeamKeyRing(sodium, [], holder(lia)));
    expect(waiting).toEqual({ state: "team-waiting" });
  });

  it("opens a team meeting with the team key released to the account, and only with a signed release", async () => {
    const lia = person("lia.moreira@exemplo.com");
    const rafael = person("rafael.souza@exemplo.com");
    const teamId = "4b0f8a52-1d6e-4f0b-9a57-2f1c8d3e6a10";
    const teamPair = sodium.crypto_box_keypair();
    const keyStatement = concat([lengthPrefixed(encoder.encode(teamId)), uint32(2), teamPair.publicKey]);
    const certificate = sign(rafael.secret, "team-key", keyStatement);
    const releaseWrap = sodium.crypto_box_seal(teamPair.privateKey, lia.identity.subarray(0, 32));
    const releaseStatement = concat([keyStatement, lengthPrefixed(encoder.encode(lia.email)), uint32(1), lia.identity, await sha256(releaseWrap)]);
    const signer = (who: Person) => ({ email: who.email, keyVersion: 1, publicIdentity: who.key.publicIdentity, accountSignature: who.key.accountSignature });
    const team: TeamForKeys = {
      folderId: teamId,
      keys: [{ version: 2, publicKey: toBase64Url(sodium, teamPair.publicKey), certificate: toBase64Url(sodium, certificate), creator: signer(rafael) }],
      myReleases: [{ version: 2, userKeyVersion: 1, wrap: toBase64Url(sodium, releaseWrap), signature: toBase64Url(sodium, sign(rafael.secret, "team-release", releaseStatement)), releaser: signer(rafael) }],
    };
    const summary = sodium.randombytes_buf(32);
    const meeting: SealedMeeting = {
      id: MEETING,
      fields: { title: seal(summary, MEETING.toLowerCase(), "title", "Reunião do time") },
      wraps: [],
      teamWraps: [{ kind: "summary", folderId: teamId, teamKeyVersion: 2, wrap: wrapFor(teamPair.publicKey, summary) }],
    };
    const opened = await openMeeting(sodium, meeting, holder(lia), new TeamKeyRing(sodium, [team], holder(lia)));
    expect(opened.state === "open" && opened.meeting.title).toBe("Reunião do time");
    const forged: TeamForKeys = { ...team, myReleases: [{ ...team.myReleases[0]!, signature: toBase64Url(sodium, sign(lia.secret, "team-release", releaseStatement)) }] };
    expect(await openMeeting(sodium, meeting, holder(lia), new TeamKeyRing(sodium, [forged], holder(lia)))).toEqual({ state: "team-waiting" });
    const otherVersion = await openMeeting(sodium, meeting, { ...holder(lia), keyVersion: 2 }, new TeamKeyRing(sodium, [team], { ...holder(lia), keyVersion: 2 }));
    expect(otherVersion).toEqual({ state: "team-waiting" });

    const ring = new TeamKeyRing(sodium, [{ ...team, myReleases: [] }], holder(lia));
    const keys: BrowserKeys = { sodium, holder: holder(lia), ring, token: "token", browserId: "browser" };
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
    let released = false;
    vi.stubGlobal("fetch", async (input: string) => {
      if (input.startsWith("/api/web/e2e/teams")) return answer(200, { teams: [released ? team : { ...team, myReleases: [] }] });
      return released ? answer(200, { meeting }) : answer(404, { error: "not-found", message: "Não encontrei essa reunião." });
    });
    try {
      expect(await openOne(keys, MEETING)).toEqual({ state: "key-waiting" });
      expect(await openOne(keys, MEETING, "another-team")).toEqual({ state: "key-waiting" });
      expect(await openOne(keys, MEETING, teamId)).toEqual({ state: "team-waiting" });
      expect(await openMeeting(sodium, meeting, holder(lia), ring)).toEqual({ state: "team-waiting" });
      released = true;
      expect((await openOne(keys, MEETING, teamId)).state).toBe("open");
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("keeps only text in a summary that came in an odd shape", () => {
    expect(readSummary({ summary: 3, sections: [{ title: "A", items: [{ text: { html: "<b>" } }, "solto", { text: "ok", mine: "sim" }] }, null] })).toEqual({ summary: "", sections: [{ title: "A", items: [{ text: "ok", mine: false }] }] });
    expect(readSummary(null)).toBeNull();
  });
});

describe("the browser vault", () => {
  it("keeps the key and the browser token sealed by a key that cannot be exported", async () => {
    const wrappingKey = await createWrappingKey();
    expect(wrappingKey.extractable).toBe(false);
    const secret = sodium.randombytes_buf(64);
    const sealed = await sealVaultSecret(wrappingKey, { identitySecret: secret, browserToken: "aveia_web_token" });
    expect(Buffer.from(sealed.data).includes(Buffer.from(secret))).toBe(false);
    const opened = await openVaultSecret(wrappingKey, sealed);
    expect(Buffer.from(opened.identitySecret).equals(Buffer.from(secret))).toBe(true);
    expect(opened.browserToken).toBe("aveia_web_token");
    await expect(openVaultSecret(await createWrappingKey(), sealed)).rejects.toThrow();
  });
});
