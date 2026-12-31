import { generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { describe, expect, it } from "vitest";
import {
  accountStatement,
  endToEndFor,
  endToEndOn,
  keyChangeStatement,
  parseKeyRegistration,
  parseLookupEmails,
  parseRecoveryWraps,
  signedMessage,
  verifyAccountSignature,
  verifyKeyChange,
} from "@/lib/e2e-keys";

const RUST_IDENTITY = "u1D_noKldM-_gg6X9g-5wUPsdBXPUU-M_Zjv9Z4FlhR0fSsyYT3s206BMD_TcG12Skfta1QBH7eC5LDcXAeQwg";
const RUST_ACCOUNT_PROOF = "WZUIv7BWaCMbB3YJAcLHWhuc-w6twC98ZIU1fwTNq2IeGKk6ccSlJrLT3hnFsQEBWcO47bihXi5WgfzkJsUlCw";
const RUST_NEXT_IDENTITY = "FO4OB_NOOhcDDG7s9m03BegNHhU_egyls0XoPOnWJkPAYp-552L4B798rG29Wv4mw7gGdb_Z-Jrw6PutUP9E3Q";
const RUST_ENDORSEMENT = "7mIJcFv_ro6CfZhWtOfDelDGBi2qaXsVyPyZkh7Louzw-Ybcd9k6MgFQf7bRIzTUP_YkD12XGveQZgEnq6SCDA";

function bytes(value: string): Buffer {
  return Buffer.from(value, "base64url");
}

function nodeIdentity(): { identity: Buffer; sign: (purpose: string, message: Buffer) => Buffer } {
  const pair = generateKeyPairSync("ed25519");
  const raw = pair.publicKey.export({ format: "der", type: "spki" }).subarray(12);
  return {
    identity: Buffer.concat([randomBytes(32), raw]),
    sign: (purpose, message) => sign(null, signedMessage(purpose, message), pair.privateKey),
  };
}

function wraps(count = 10): { slot: number; wrap: string }[] {
  return Array.from({ length: count }, (_, slot) => ({ slot, wrap: randomBytes(160).toString("base64url") }));
}

describe("end-to-end public keys", () => {
  it("accepts the account proof made by the desktop crate", () => {
    expect(verifyAccountSignature(bytes(RUST_IDENTITY), "lia.moreira@exemplo.com", bytes(RUST_ACCOUNT_PROOF))).toBe(true);
    expect(verifyAccountSignature(bytes(RUST_IDENTITY), " Lia.Moreira@Exemplo.com ", bytes(RUST_ACCOUNT_PROOF))).toBe(true);
    expect(verifyAccountSignature(bytes(RUST_IDENTITY), "caio.tavares@exemplo.com", bytes(RUST_ACCOUNT_PROOF))).toBe(false);
    expect(verifyAccountSignature(bytes(RUST_NEXT_IDENTITY), "lia.moreira@exemplo.com", bytes(RUST_ACCOUNT_PROOF))).toBe(false);
  });

  it("accepts the key change endorsed by the previous key in the desktop crate", () => {
    expect(verifyKeyChange(bytes(RUST_IDENTITY), bytes(RUST_NEXT_IDENTITY), 2, bytes(RUST_ENDORSEMENT))).toBe(true);
    expect(verifyKeyChange(bytes(RUST_IDENTITY), bytes(RUST_NEXT_IDENTITY), 3, bytes(RUST_ENDORSEMENT))).toBe(false);
    expect(verifyKeyChange(bytes(RUST_NEXT_IDENTITY), bytes(RUST_NEXT_IDENTITY), 2, bytes(RUST_ENDORSEMENT))).toBe(false);
  });

  it("binds the purpose so an account proof is not a key change", () => {
    const person = nodeIdentity();
    const statement = accountStatement(person.identity, "lia.moreira@exemplo.com");
    expect(verifyAccountSignature(person.identity, "lia.moreira@exemplo.com", person.sign("account", statement))).toBe(true);
    expect(verifyAccountSignature(person.identity, "lia.moreira@exemplo.com", person.sign("key-change", statement))).toBe(false);
    const next = nodeIdentity();
    expect(verifyKeyChange(person.identity, next.identity, 2, person.sign("key-change", keyChangeStatement(next.identity, 2)))).toBe(true);
  });

  it("refuses broken sizes without throwing", () => {
    expect(verifyAccountSignature(Buffer.alloc(10), "lia.moreira@exemplo.com", Buffer.alloc(64))).toBe(false);
    expect(verifyAccountSignature(bytes(RUST_IDENTITY), "lia.moreira@exemplo.com", Buffer.alloc(10))).toBe(false);
  });

  it("reads a registration and checks every field", () => {
    const parsed = parseKeyRegistration({ publicIdentity: RUST_IDENTITY, accountSignature: RUST_ACCOUNT_PROOF, recoveryWraps: wraps() });
    expect(parsed.publicIdentity.length).toBe(64);
    expect(parsed.endorsement).toBeNull();
    expect(parsed.reset).toBe(false);
    expect(parsed.recoveryWraps).toHaveLength(10);
    expect(() => parseKeyRegistration({ publicIdentity: "abc", accountSignature: RUST_ACCOUNT_PROOF, recoveryWraps: wraps() })).toThrow();
    expect(() => parseKeyRegistration({ publicIdentity: "+/==", accountSignature: RUST_ACCOUNT_PROOF, recoveryWraps: wraps() })).toThrow();
    expect(() => parseKeyRegistration({ publicIdentity: RUST_IDENTITY, accountSignature: RUST_ACCOUNT_PROOF, recoveryWraps: wraps(9) })).toThrow();
  });

  it("wants ten distinct slots with wraps of a sane size", () => {
    const repeated = wraps().map((entry, index) => (index === 9 ? { ...entry, slot: 0 } : entry));
    expect(() => parseRecoveryWraps(repeated)).toThrow();
    const outside = wraps().map((entry, index) => (index === 9 ? { ...entry, slot: 10 } : entry));
    expect(() => parseRecoveryWraps(outside)).toThrow();
    const tiny = wraps().map((entry, index) => (index === 9 ? { ...entry, wrap: randomBytes(20).toString("base64url") } : entry));
    expect(() => parseRecoveryWraps(tiny)).toThrow();
    expect(parseRecoveryWraps(wraps()).map((entry) => entry.slot)).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9]);
  });

  it("normalizes the lookup emails and caps them", () => {
    expect(parseLookupEmails([" Lia.Moreira@Exemplo.com", "lia.moreira@exemplo.com", "nada"])).toEqual(["lia.moreira@exemplo.com"]);
    expect(() => parseLookupEmails([])).toThrow();
    expect(() => parseLookupEmails(Array.from({ length: 51 }, (_, index) => `p${index}@exemplo.com`))).toThrow();
  });

  it("stays off unless the flag says on", () => {
    expect(endToEndOn({})).toBe(false);
    expect(endToEndOn({ AVEIA_E2E: "off" })).toBe(false);
    expect(endToEndOn({ AVEIA_E2E: " ON " })).toBe(true);
  });

  it("turns on for the listed people only", () => {
    const env = { AVEIA_E2E: "off", AVEIA_E2E_EMAILS: "lia.moreira@exemplo.com, Caio.Tavares@Exemplo.com,nada" };
    expect(endToEndFor({ email: "LIA.moreira@exemplo.com" }, env)).toBe(true);
    expect(endToEndFor({ email: "caio.tavares@exemplo.com" }, env)).toBe(true);
    expect(endToEndFor({ email: "rui.lopes@exemplo.com" }, env)).toBe(false);
    expect(endToEndFor({ email: "rui.lopes@exemplo.com" }, { AVEIA_E2E: "on" })).toBe(true);
    expect(endToEndFor({ email: "lia.moreira@exemplo.com" }, {})).toBe(false);
  });
});
