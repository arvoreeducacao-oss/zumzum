import { randomBytes } from "node:crypto";
import { describe, expect, it } from "vitest";
import { DEFAULT_LABEL, MAX_LABEL_LENGTH, parseApproval, parseLabel, parseLinkInput, parseNonce } from "@/lib/device-links";

function bytes(size: number): string {
  return randomBytes(size).toString("base64url");
}

describe("device link input", () => {
  it("reads the new computer's offer with exact sizes", () => {
    const parsed = parseLinkInput({ ephemeralPublic: bytes(32), commitment: bytes(32), label: "Notebook" });
    expect(parsed.ephemeralPublic).toHaveLength(32);
    expect(parsed.commitment).toHaveLength(32);
    expect(parsed.label).toBe("Notebook");
    expect(() => parseLinkInput({ ephemeralPublic: bytes(33), commitment: bytes(32) })).toThrow();
    expect(() => parseLinkInput({ ephemeralPublic: bytes(32) })).toThrow();
    expect(() => parseLinkInput(null)).toThrow();
  });

  it("cleans the label and falls back to a default", () => {
    expect(parseLabel(undefined)).toBe(DEFAULT_LABEL);
    expect(parseLabel("   ")).toBe(DEFAULT_LABEL);
    expect(parseLabel("Mac\n da​ Lia‮")).toBe("Mac da Lia");
    expect([...parseLabel("ç".repeat(200))]).toHaveLength(MAX_LABEL_LENGTH);
    expect(() => parseLabel(["Mac"])).toThrow();
  });

  it("wants nonces of 32 bytes and an approval with a sealed key and a signature", () => {
    expect(parseNonce({ nonce: bytes(32) })).toHaveLength(32);
    expect(() => parseNonce({ nonce: bytes(16) })).toThrow();
    expect(() => parseNonce({})).toThrow();
    const approval = parseApproval({ sealed: bytes(112), signature: bytes(64) });
    expect(approval.sealed).toHaveLength(112);
    expect(approval.signature).toHaveLength(64);
    expect(() => parseApproval({ sealed: bytes(112) })).toThrow();
    expect(() => parseApproval({ sealed: bytes(113), signature: bytes(64) })).toThrow();
  });
});
